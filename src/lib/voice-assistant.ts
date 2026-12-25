/* lib/voice-assistant.ts — the voice assistant's brain: one spoken (or typed)
 * Hebrew sentence in, one change or answer out.
 *
 *  - "תפתח תצפית בנחל תבור"   → a new ongoing observation (status 'active',
 *                               startTime now, GPS point if available)
 *  - "תוסיף 2 חיוואים"         → sightings merged into the active observation
 *  - "סגור תצפית"              → status 'completed', endTime, durationMinutes
 *  - "מתי ראיתי נשר מקראי?"    → a summary answer from the journal's history
 *
 * Gemini only *interprets* the sentence (lib/gemini.ts, structured JSON);
 * every change is applied here in code, to an ordinary Observation saved
 * through the repository — so it shows up in the journal and syncs to
 * Firebase like any other observation, and the last change can be undone.
 * History questions run in two steps: Gemini turns the question into a
 * filter, the matching observations are picked here, and Gemini writes the
 * answer from just those rows. */

import { listObservations, saveObservation, deleteObservation, listLocationRows } from '../db/repository';
import { listRegionSpecies, activeRegion, ensureTanzaniaTags, israelAbundance } from './regions';
import { SPECIES_DETAILS } from '../data/species-data';
import { entriesOf } from './observation';
import { parseObservationVoice } from './voice-parse';
import { geminiJson, geminiText } from './gemini';
import type { Observation, SpeciesEntry, LocationRow } from '../types';

type Action = 'open' | 'add' | 'close' | 'query' | 'answer' | 'unknown';

interface Interpretation {
  action: Action;
  locationName?: string;
  entries?: { species: string; quantity?: number; mode?: 'add' | 'set' | 'remove'; note?: string }[];
  query?: { species?: string[]; locations?: string[]; from?: string; to?: string };
  reply?: string;
  /** Words after the place that sounded like birds but none was recognized. */
  unheard?: string;
  /** "תצפית חדשה" said outright — a new one even when one is already open. */
  fresh?: boolean;
}

export interface AssistantResult {
  /** What to show the user. */
  reply: string;
  /** The active observation after this command (null = none open). */
  active: Observation | null;
  /** True when the command changed data that can be undone. */
  undoable: boolean;
  /** True when this command opened a new observation. */
  opened?: boolean;
  /** The place said isn't a known one but sounds like some — pick one
   * (or keep the name as said); nothing was opened yet. */
  choosePlace?: { said: string; options: string[]; command: string };
}

/* ---------- understanding a spoken place name ---------- */

/** "אתר טבלן", "בשמורת החולה" → comparable letters only. */
function normPlace(s: string): string {
  return s.toLowerCase()
    .replace(/^(?:ב-?|ל-?)(?=\S{3})/, '')
    .replace(/(?:^|\s)(?:אתר|האתר|מקום|המקום|ליד|באזור|אזור|של)(?=\s|$)/g, ' ')
    .replace(/[ךםןףץ]/g, (c) => ({ ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' } as Record<string, string>)[c]!)
    .replace(/["'׳״.,()\-–]/g, ' ').replace(/\s+/g, ' ').trim();
}

function levenshtein(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length]!;
}

/** 0–1: how much a known place sounds like what was said. */
function placeScore(said: string, known: string): number {
  const a = normPlace(said);
  const b = normPlace(known);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ac = a.replace(/\s/g, '');
  const bc = b.replace(/\s/g, '');
  if (bc.includes(ac) || ac.includes(bc)) return 0.9 * Math.min(ac.length, bc.length) / Math.max(ac.length, bc.length) + 0.1;
  // the best-matching word of the known name for each word said
  const words = b.split(' ');
  const per = a.split(' ').map((w) => Math.max(...words.map((k) => 1 - levenshtein(w, k) / Math.max(w.length, k.length))));
  const wordScore = per.reduce((x, y) => x + y, 0) / per.length;
  const whole = 1 - levenshtein(ac, bc) / Math.max(ac.length, bc.length);
  return Math.max(wordScore * 0.95, whole);
}

/** Known places (saved ones and past observations') that sound like `said`, best first. */
export async function placeSuggestions(said: string, limit = 5): Promise<{ name: string; score: number }[]> {
  const [locations, observations] = await Promise.all([listLocationRows(), listObservations()]);
  const uses = new Map<string, number>();
  for (const l of locations) if (l.name && !l.deleted) uses.set(l.name, (uses.get(l.name) ?? 0) + 1);
  for (const o of observations) if (!o.deleted && o.locationName) uses.set(o.locationName, (uses.get(o.locationName) ?? 0) + 1);
  return [...uses.entries()]
    .map(([name, n]) => ({ name, score: placeScore(said, name) + Math.min(n, 20) / 1000 }))
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Starts the new observation's route on the Android app. */
async function startRouteFor(o: Observation): Promise<'on' | 'denied' | 'off'> {
  const { isNativeApp } = await import('./native');
  if (!isNativeApp()) return 'off';
  const t = await import('./active-tracking');
  if (!t.autoTrackEnabled()) return 'off';
  // never hold up the reply: a permission prompt or a slow GPS start reports later
  const timeout = new Promise<'off'>((r) => setTimeout(() => r('off'), 4000));
  try { return await Promise.race([t.startObservationTracking(o).then((ok) => (ok ? 'on' as const : 'denied' as const)), timeout]); } catch { return 'denied'; }
}

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    action: { type: 'STRING', enum: ['open', 'add', 'close', 'query', 'answer', 'unknown'] },
    locationName: { type: 'STRING' },
    entries: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          species: { type: 'STRING' },
          quantity: { type: 'INTEGER' },
          mode: { type: 'STRING', enum: ['add', 'set', 'remove'] },
          note: { type: 'STRING' },
        },
        required: ['species'],
      },
    },
    query: {
      type: 'OBJECT',
      properties: {
        species: { type: 'ARRAY', items: { type: 'STRING' } },
        locations: { type: 'ARRAY', items: { type: 'STRING' } },
        from: { type: 'STRING' },
        to: { type: 'STRING' },
      },
    },
    reply: { type: 'STRING' },
  },
  required: ['action'],
};

const SYSTEM = `אתה עוזר קולי באפליקציית יומן צפרות בעברית. המשתמש מדבר בשטח, והתמלול עלול להכיל שגיאות. החזר JSON בלבד לפי הסכמה.

פעולות (action):
- "open": המשתמש פותח תצפית מתמשכת חדשה ("תפתח תצפית ב..."). locationName = שם המקום. אם הוא תואם (גם בקירוב) למקום מרשימת המקומות, השתמש בשם המדויק מהרשימה. אם באותו משפט נאמרו גם ציפורים, הוסף אותן ל-entries.
- "add": המשתמש מדווח על ציפורים בתצפית הפעילה ("תוסיף 2 חיוואים", "ראיתי עוד כוס חורבות", "עוד 3 עגורים"). לכל מין: species, quantity (ברירת מחדל 1), mode:
  "add" = להוסיף לכמות הקיימת (ברירת המחדל: "תוסיף", "עוד", "ראיתי"),
  "set" = לקבוע כמות מדויקת ("בעצם יש 5", "תתקן ל-4", "סה״כ 7"),
  "remove" = להסיר את המין ("תמחק", "טעות, לא היה").
  note = פרט נוסף שנאמר על אותו מין (מגדר, גיל, התנהגות), אם יש.
- "close": סגירת התצפית הפעילה ("סגור תצפית", "סיימתי").
- "query": שאלה על היסטוריית התצפיות ("מתי ראיתי...", "תן לי את הלוג של...", "כמה פעמים..."). מלא query: species (שמות מדויקים מרשימת המינים), locations (שמות מדויקים מרשימת המקומות — כל השמות שמתאימים), from/to בפורמט YYYY-MM-DD אם נאמר טווח זמן (למשל "בתקופה האחרונה" = 3 החודשים האחרונים, "השנה" = מתחילת השנה). השאר ריק את מה שלא נאמר.
- "answer": שאלה על התצפית הפעילה עצמה ("מה ראיתי עד עכשיו?", "כמה זמן אני כאן?") — כתוב את התשובה ב-reply לפי מצב התצפית הפעילה.
- "unknown": לא ברור — כתוב ב-reply שאלה קצרה או הסבר.

שמות מינים: תמיד צורת היחיד ושם המין המדויק מרשימת המינים, גם כשנאמר ברבים או בשם עממי/חלקי (למשל "חיוואים" → השם המלא מהרשימה שמתאים). רק אם אין שום מין מתאים ברשימה, כתוב את השם כפי שנאמר, ביחיד.
reply: משפט קצר בעברית שמסכם מה הבנת (למשל "נוספו 2 חיוויאי נחשים").`;

/* ---------- active observation ---------- */

export async function getActiveObservation(): Promise<Observation | null> {
  return (await listActiveObservations())[0] ?? null;
}

/** Every open (ongoing) observation, newest first. */
export async function listActiveObservations(): Promise<Observation[]> {
  const all = await listObservations();
  return all.filter((o) => o.status === 'active' && !o.deleted).sort((a, b) => ((a.startTime || a.dateTime) < (b.startTime || b.dateTime) ? 1 : -1));
}

/** Last change, for "ביטול": each touched observation as it was before
 * (null = it didn't exist, so undo deletes it). */
let undoStack: { id: string; before: Observation | null; after?: string }[] = [];
let undoAt = 0;
/** Undo works for 10 minutes, and only while nothing else changed the observation. */
const UNDO_MS = 10 * 60_000;

export function canUndo(): boolean { return undoStack.length > 0 && Date.now() - undoAt < UNDO_MS; }

/** Undoes the last voice command — only while it's safe: within 10 minutes,
 * nothing else has changed the observation since, and an observation that
 * already has birds is never removed. */
export async function undoLast(): Promise<{ active: Observation | null; error?: string }> {
  const steps = undoStack;
  if (!steps.length || Date.now() - undoAt >= UNDO_MS) { undoStack = []; return { active: await getActiveObservation(), error: 'אין פעולה אחרונה לבטל.' }; }
  for (const st of steps) {
    const now = (await listObservations()).find((o) => o.id === st.id);
    if (now && st.after && now.updatedAt !== st.after) {
      undoStack = [];
      return { active: await getActiveObservation(), error: 'התצפית השתנתה מאז, ולכן לא ביטלתי כלום. אפשר לתקן אותה ידנית.' };
    }
    if (!st.before && now && entriesOf(now).some((e) => e.species)) {
      undoStack = [];
      return { active: await getActiveObservation(), error: 'בתצפית הזו כבר יש ציפורים, ולכן לא מחקתי אותה. אפשר לסגור או למחוק אותה ידנית.' };
    }
  }
  undoStack = [];
  for (const { id, before } of [...steps].reverse()) {
    if (before) await saveObservation({ ...before });
    else await deleteObservation(id);
  }
  return { active: await getActiveObservation() };
}

function clone(o: Observation): Observation {
  return JSON.parse(JSON.stringify(o)) as Observation;
}

function minutesBetween(fromIso: string, toIso: string): number {
  return Math.max(0, Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60000));
}

export function fmtDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} דק׳`;
  return m ? `${h} ש׳ ${m} דק׳` : `${h} ש׳`;
}

function getPosition(o: PositionOptions): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null), o,
    );
  });
}

/** Where the user is — fast: a recent fix the phone already has (up to 2
 * minutes old) first, a fresh GPS fix only if there's none. */
async function currentPosition(timeoutMs = 7000): Promise<{ lat: number; lng: number } | null> {
  if (!('geolocation' in navigator)) return null;
  return (await getPosition({ enableHighAccuracy: false, maximumAge: 120000, timeout: 1500 }))
    ?? getPosition({ enableHighAccuracy: true, maximumAge: 30000, timeout: timeoutMs });
}

function speciesSummary(o: Observation): string {
  const list = entriesOf(o).filter((e) => e.species);
  if (!list.length) return 'עדיין אין מינים';
  return list.map((e) => (e.quantity > 1 ? `${e.species} ×${e.quantity}` : e.species)).join(', ');
}

/** Merges spoken sightings into an entries list; returns a short Hebrew line per change. */
function applyEntries(entries: SpeciesEntry[], changes: NonNullable<Interpretation['entries']>, known: Set<string>): string[] {
  const done: string[] = [];
  for (const c of changes) {
    const species = c.species?.trim();
    if (!species) continue;
    const qty = Math.max(0, Math.round(c.quantity ?? 1));
    const mode = c.mode ?? 'add';
    const i = entries.findIndex((e) => e.species === species);
    const unknownMark = known.has(species) ? '' : ' (לא ברשימת המינים)';
    if (mode === 'remove') {
      if (i >= 0) { entries.splice(i, 1); done.push(`הוסר: ${species}`); }
      continue;
    }
    if (i >= 0) {
      const e = entries[i]!;
      e.quantity = mode === 'set' ? Math.max(1, qty) : e.quantity + Math.max(1, qty);
      if (c.note) e.note = e.note ? `${e.note}; ${c.note}` : c.note;
      done.push(`${species}: ${e.quantity}${unknownMark}`);
    } else {
      entries.push({ species, quantity: Math.max(1, qty), ...(c.note ? { note: c.note } : {}), images: [] });
      // a rare species is said out loud, so a mis-heard name gets noticed
      const ab = activeRegion() === 'tz' ? null : israelAbundance(SPECIES_DETAILS[species]?.sci);
      const rare = ab && ['rare', 'vrare', 'vagrant'].includes(ab.level) ? ` (⚠ ${ab.label} בישראל — כדאי לוודא)` : '';
      done.push(`נוסף ${species}${qty > 1 ? ` ×${qty}` : ''}${unknownMark}${rare}`);
    }
  }
  return done;
}

function metersBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371000;
}

/** A name for where the user stands now: a saved place within 1.5 km, a past
 * observation's place within 1 km, or the locality from OpenStreetMap. */
async function placeHere(gps: { lat: number; lng: number }, locations: LocationRow[]): Promise<string> {
  let best: { name: string; d: number } | null = null;
  for (const l of locations) {
    if (l.lat == null || l.lng == null || !l.name) continue;
    const d = metersBetween(gps, { lat: l.lat, lng: l.lng });
    if (d <= 1500 && (!best || d < best.d)) best = { name: l.name, d };
  }
  if (best) return best.name;
  for (const o of await listObservations()) {
    if (o.deleted || o.lat == null || o.lng == null || !o.locationName) continue;
    const d = metersBetween(gps, { lat: o.lat, lng: o.lng });
    if (d <= 1000 && (!best || d < best.d)) best = { name: o.locationName, d };
  }
  return best?.name ?? '';
}

/** The locality from OpenStreetMap ("ליד כפר בלום"), or '' — slow, so run after opening. */
async function mapPlaceName(gps: { lat: number; lng: number }): Promise<string> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=he&lat=${gps.lat}&lon=${gps.lng}`, { signal: ctrl.signal });
    clearTimeout(t);
    const a = ((await res.json()) as { address?: Record<string, string> }).address ?? {};
    const name = a.nature_reserve || a.park || a.village || a.hamlet || a.suburb || a.town || a.city || a.municipality || a.county || a.state;
    if (name) return `ליד ${name}`;
  } catch { /* offline, or the service didn't answer */ }
  return '';
}

const HERE_NAME = 'מיקום נוכחי';

/** An observation opened as "מיקום נוכחי" gets the map's place name once it arrives. */
function nameFromMapLater(id: string, gps: { lat: number; lng: number }): void {
  void mapPlaceName(gps).then(async (name) => {
    if (!name) return;
    const o = (await listObservations()).find((x) => x.id === id);
    if (o && o.locationName === HERE_NAME) await saveObservation({ ...o, locationName: name, updatedAt: new Date().toISOString() });
  }).catch(() => undefined);
}

async function openObservation(locationName: string, locations: LocationRow[]): Promise<Observation> {
  const now = new Date().toISOString();
  const gps = await currentPosition(10000);
  const saved = locations.find((l) => l.name === locationName && l.lat != null && l.lng != null);
  const point = gps ?? (saved ? { lat: saved.lat!, lng: saved.lng! } : null);
  // "תפתח תצפית" / "כאן": named after a known place where the user stands,
  // or "מיקום נוכחי" now and the map's place name a moment later
  if (!locationName && gps) locationName = (await placeHere(gps, locations)) || HERE_NAME;
  // in Tanzania a new observation is tagged "חו״ל" and "טנזניה"
  const tzTags = activeRegion() === 'tz' ? await ensureTanzaniaTags() : [];
  return {
    id: crypto.randomUUID(),
    dateTime: now,
    startTime: now,
    status: 'active',
    locationName,
    ...(activeRegion() === 'tz' ? { region: 'tz' as const } : {}),
    lat: point?.lat ?? null,
    lng: point?.lng ?? null,
    project: tzTags[0] ?? '',
    tags: tzTags,
    entries: [],
    images: [],
    notes: '',
    deleted: false,
    updatedAt: now,
  };
}

async function closeObservation(o: Observation): Promise<Observation> {
  const end = new Date().toISOString();
  return { ...o, status: 'completed', endTime: end, durationMinutes: minutesBetween(o.startTime || o.dateTime, end) };
}

/** The window's "סגירת תצפית" button — closes without going through Gemini. */
export async function closeActiveObservation(): Promise<AssistantResult> {
  const active = await getActiveObservation();
  if (!active) return { reply: 'אין תצפית פעילה לסגור.', active: null, undoable: false };
  const before = clone(active);
  const closed = await closeObservation(active);
  await saveObservation(closed);
  undoStack = [{ id: closed.id, before, after: closed.updatedAt }];
  undoAt = Date.now();
  return { reply: closedReply(closed), active: null, undoable: true };
}

function closedReply(o: Observation): string {
  const count = entriesOf(o).filter((e) => e.species).length;
  return `התצפית ב${o.locationName || 'מקום'} נסגרה. משך: ${fmtDuration(o.durationMinutes ?? 0)} · ${count} מינים.\n${speciesSummary(o)}`;
}

/* ---------- history questions ---------- */

const MAX_ROWS = 400;

function dayOf(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function timeOf(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function obsLine(o: Observation): string {
  const birds = entriesOf(o).filter((e) => e.species).map((e) => `${e.species} ×${e.quantity}${e.note ? ` (${e.note})` : ''}`).join(', ');
  const notes = o.notes?.trim() ? ` | הערות: ${o.notes.trim().replace(/\s+/g, ' ').slice(0, 160)}` : '';
  return `${dayOf(o.dateTime)} ${timeOf(o.dateTime)} | ${o.locationName || 'ללא מיקום'} | ${birds || 'ללא מינים'}${notes}`;
}

/** The window shows replies as plain text: drop Markdown that Gemini may
 * still add (**bold**, "* " bullets, "# " headings). */
function plainText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^\s*[*-]\s+/gm, '• ')
    .replace(/^#+\s*/gm, '')
    .trim();
}

async function answerQuestion(question: string, q: NonNullable<Interpretation['query']>): Promise<string> {
  const species = new Set((q.species ?? []).filter(Boolean));
  const locations = (q.locations ?? []).filter(Boolean);
  const all = await listObservations();
  const matches = all.filter((o) => {
    if (species.size && !entriesOf(o).some((e) => species.has(e.species))) return false;
    if (locations.length && !locations.some((l) => o.locationName === l || o.locationName.includes(l))) return false;
    const day = dayOf(o.dateTime);
    if (q.from && day < q.from) return false;
    if (q.to && day > q.to) return false;
    return true;
  });
  if (!matches.length) return 'לא מצאתי תצפיות שמתאימות לשאלה.';
  const rows = matches.slice(0, MAX_ROWS);
  const more = matches.length > rows.length ? `\n(מוצגות ${rows.length} התצפיות האחרונות מתוך ${matches.length} שמתאימות.)` : '';
  return plainText(await geminiText(
    'אתה עוזר ביומן צפרות. ענה בעברית, בקצרה ובצורה מסודרת, רק לפי שורות התצפיות שניתנו (כל שורה: תאריך שעה | מקום | מינים ×כמות | הערות). סדר לפי תאריך, מהחדש לישן, וציין מקומות וכמויות. אם מבקשים "לוג", הצג רשימה של התצפיות, שורה לכל תצפית שמתחילה ב-"• ". טקסט רגיל בלבד, בלי עיצוב Markdown (בלי כוכביות ובלי #). אל תמציא נתונים.',
    `השאלה: ${question}\n\nהיום: ${dayOf(new Date().toISOString())}\nמספר התצפיות שמתאימות: ${matches.length}${more}\n\nתצפיות:\n${rows.map(obsLine).join('\n')}`,
    35000,
  ));
}

/* ---------- one command ---------- */

/* ---------- understood without Gemini ----------
 * Opening / closing an observation and adding birds are the common, simple
 * cases — handled right here, instantly and offline. Gemini is only asked
 * about the rest (questions, unusual phrasing). */

const OPEN_RE = /(?:^|\s)(?:תפתח|פתח|לפתוח|תפתחי|פותח|פותחת|נפתח|תתחיל|התחל|להתחיל|מתחיל|מתחילה)\s+(?:לי\s+)?(?:את\s+)?(?:ה)?(?:תצפית|מיקום|תצפית\s+חדשה|מיקום\s+חדש)(?:\s+חדשה|\s+חדש)?\s*(.*)$/;
/** Where a place ends and the birds start: "עם", "ותרשום (לי)", "ותוסיף", "וראיתי"… */
const BIRDS_AFTER_RE = /\s+(?:עם|וגם|ויש|ו?ראיתי|ו?ראינו|ו?(?:תרשום|תרשמי|רשום|לרשום|תוסיף|תוסיפי|הוסף|להוסיף|תכניס|תשים)(?:\s+לי)?(?:\s+גם)?)\s+/;
/** "כאן", "במקום הזה", "במיקום שלי", "איפה שאני נמצא" — where the user stands. */
const HERE_RE = /^(?:ב|ל)?(?:כאן|פה|הנה|עכשיו|ה?מקום\s+(?:הזה|הנוכחי|שלי|שאני\s+נמצא(?:\s+בו)?)|ה?מיקום\s+(?:הזה|הנוכחי|שלי|שאני\s+נמצא(?:\s+בו)?)|ה?אזור\s+(?:הזה|הנוכחי)|איפה\s+ש?אני(?:\s+נמצא|\s+עומד)?|מה\s+שאני\s+נמצא)(?:\s+(?:עכשיו|כרגע|בבקשה))?$/;
const CLOSE_RE = /(?:^|\s)(?:תסגור|סגור|לסגור|תסגרי|סוגר|סוגרת|סיימתי|סיים|לסיים|תסיים|סיום)(?:\s+(?:את\s+)?(?:ה)?תצפית)?\s*$/;

/** "בנחל תבור" → "נחל תבור" (a known place wins as said). */
function placeFrom(rest: string, locations: string[]): string {
  const said = rest.replace(/[.,!?]+$/g, '').replace(/\s+(?:עכשיו|כרגע|בבקשה)$/, '').trim();
  // "במקום הזה" / "כאן" — no name: the GPS names it. A long sentence or one
  // with a request in it is no place name either.
  if (!said || HERE_RE.test(said) || said.split(/\s+/).length > 5 || /(?:^|\s)ו?(?:תרשום|תוסיף|רשום|ראיתי|שאני)(?:\s|$)/.test(said)) return '';
  const known = [...locations].sort((a, b) => b.length - a.length).find((l) => said.includes(l));
  if (known) return known;
  const stripped = said.replace(/^(?:ב-?|באזור\s+|ליד\s+|של\s+|ב\s+)/, '').trim();
  return stripped || said;
}

/** A word without its plural / feminine ending, so "עגורים אפורים" meets
 * "עגור אפור", "שקנאים" meets "שקנאי" and "חסידות לבנות" "חסידה לבנה". */
function stem(word: string): string {
  return word.replace(/[.,!?"'׳״]/g, '').replace(/(?:ים|ות)$/, '').replace(/[יהת]$/, '');
}

/** The species named in a phrase: as written, or in the plural. */
function speciesIn(chunk: string, species: string[]): string | undefined {
  const exact = parseObservationVoice(chunk, species, []).species;
  if (exact) return exact;
  const words = new Set(chunk.split(/\s+/).map(stem).filter((w) => w.length > 1));
  let best: string | undefined;
  for (const name of species) {
    const parts = name.split(/[\s-]+/).map(stem).filter(Boolean);
    if (parts.length && parts.every((p) => words.has(p)) && (!best || name.length > best.length)) best = name;
  }
  if (best) return best;
  // a word or two mis-heard ("עגורים אפרים", "שקנאי מצוע"): each word of the
  // name close enough to one said
  // compared by sound: "הקו האיטי" is "עקב עיטי" (ע/ה/א, ק/כ, ב/ו, ט/ת alike)
  const said = [...words].filter((w) => w.length >= 2).map(sound);
  let fuzzy: { name: string; d: number } | undefined;
  for (const name of species) {
    const parts = name.split(/[\s-]+/).map(stem).filter(Boolean).map(sound);
    if (!parts.length || parts.join('').length < 4) continue;
    let total = 0;
    let ok = true;
    for (const p of parts) {
      const d = Math.min(...said.map((w) => levenshtein(w, p)));
      if (d > (p.length <= 4 ? 1 : 2)) { ok = false; break; }
      total += d;
    }
    if (ok && (!fuzzy || total < fuzzy.d || (total === fuzzy.d && name.length > fuzzy.name.length))) fuzzy = { name, d: total };
  }
  if (fuzzy) return fuzzy.name;
  // just the first word ("נשר", "חסידות") — the species of that name most
  // reported in Israel ("נשר מקראי", "חסידה לבנה")
  let top: { name: string; n: number } | undefined;
  for (const name of species) {
    const first = stem(name.split(/[\s-]+/)[0] ?? '');
    if (!first || first.length < 2 || !words.has(first)) continue;
    // the one this user records most, then the one most reported in Israel
    const n = (personalCounts.get(name) ?? 0) * 1e7 + (israelAbundance(SPECIES_DETAILS[name]?.sci)?.records ?? 0);
    if (!top || n > top.n) top = { name, n };
  }
  return top?.name;
}

/** How many of the user's observations have each species (for "נשר" alone). */
let personalCounts = new Map<string, number>();
async function loadPersonalCounts(): Promise<void> {
  const m = new Map<string, number>();
  for (const o of await listObservations()) {
    if (o.deleted) continue;
    for (const e of entriesOf(o)) if (e.species) m.set(e.species, (m.get(e.species) ?? 0) + 1);
  }
  personalCounts = m;
}

/** A Hebrew word as it sounds: no "ה" of the definite article, and letters
 * a speech recognizer mixes up made one (ע/ה/א, ק/כ, ב/ו, ט/ת, ס/ש). */
function sound(word: string): string {
  const w = word.length > 3 && word.startsWith('ה') ? word.slice(1) : word;
  return w.replace(/[עהא]/g, 'א').replace(/[כקך]/g, 'ק').replace(/[בו]/g, 'ב').replace(/[טת]/g, 'ת').replace(/ס/g, 'ש').replace(/ם/g, 'מ').replace(/ן/g, 'נ').replace(/ף/g, 'פ').replace(/ץ/g, 'צ');
}

const NUMBER_START = '(?=\\d|אחד|אחת|שני|שתי|שלוש|ארבע|חמש|שש|שבע|שמונה|תשע|עשר)';

/** Each bird in "2 נשרים ושלושה עגורים" — known species names only. */
function birdsFrom(text: string, species: string[]): { species: string; quantity: number }[] {
  const out: { species: string; quantity: number }[] = [];
  // "…ושלושה …" starts the next bird; a plain "ו" may be part of a name
  const chunks: string[] = [];
  for (const chunk of text.split(new RegExp(`,|\\s+וגם\\s+|\\s+גם\\s+|\\s+ו${NUMBER_START}`))) {
    // "3 עגורים ונשר": a plain "ו" starts another bird when both sides name one
    let rest = chunk;
    let i = rest.indexOf(' ו');
    while (i > 0) {
      const left = rest.slice(0, i);
      const right = rest.slice(i + 2);
      if (speciesIn(left, species) && speciesIn(right, species)) { chunks.push(left); rest = right; i = rest.indexOf(' ו'); }
      else i = rest.indexOf(' ו', i + 2);
    }
    chunks.push(rest);
  }
  for (const chunk of chunks) {
    const name = speciesIn(chunk, species);
    if (name && !out.some((o) => o.species === name)) out.push({ species: name, quantity: parseObservationVoice(chunk, [], []).quantity });
  }
  return out;
}

function localInterpretation(text: string, species: string[], locations: string[], active: Observation | null): Interpretation | null {
  const t = text.trim().replace(/\s+/g, ' ');
  const open = t.match(OPEN_RE);
  if (open) {
    // "תפתח תצפית בנחל תבור עם 2 נשרים", "…במקום שאני נמצא ותרשום לי עקב עיטי":
    // the place comes first, the birds after the joining words
    const rest = open[1] || '';
    const joined = rest.match(BIRDS_AFTER_RE);
    const placePart = joined ? rest.slice(0, joined.index) : rest;
    const birdPart = joined ? rest.slice(joined.index! + joined[0].length) : '';
    let birds = birdsFrom(birdPart, species);
    let place = placeFrom(placePart, locations);
    // no joining word, but the whole rest is birds ("תפתח תצפית 2 נשרים")
    if (!joined && !birds.length) { const all = birdsFrom(rest, species); if (all.length && !locations.some((l) => rest.includes(l))) { birds = all; place = ''; } }
    return { action: 'open', locationName: place, entries: birds.map((b) => ({ ...b, mode: 'add' as const })), reply: '', fresh: /תצפית\s+חדשה|מיקום\s+חדש/.test(t), ...(birdPart && !birds.length ? { unheard: birdPart } : {}) };
  }
  if (CLOSE_RE.test(t)) return { action: 'close', reply: '' };
  // birds: "תוסיף 2 נשרים", "ראיתי שלושה עגורים", or just "2 נשרים" —
  // with no observation open, one opens right here for them
  if (!/[?]|מתי|כמה פעמים|איפה ראיתי|האם/.test(t)) {
    const birds = birdsFrom(t.replace(/^(?:תוסיף|הוסף|להוסיף|תוסיפי|ראיתי|ראינו|שמעתי|יש)\s+/, ''), species);
    if (birds.length) return { action: active ? 'add' : 'open', locationName: '', entries: birds.map((b) => ({ ...b, mode: 'add' as const })), reply: '' };
  }
  return null;
}

/** `placeAsSaid`: open at the place name exactly as given (picked from the
 * suggestions, or "keep it as I said"). */
export async function runCommand(text: string, opts: { placeAsSaid?: string } = {}): Promise<AssistantResult> {
  const [species, locations, active] = await Promise.all([listRegionSpecies(), listLocationRows(), getActiveObservation(), loadPersonalCounts()]);
  const local = localInterpretation(text, species, locations.map((l) => l.name), active);
  if (local?.action === 'open' && opts.placeAsSaid != null) local.locationName = opts.placeAsSaid;
  else if (local?.action === 'open' && local.locationName && !locations.some((l) => l.name === local.locationName)) {
    // a place we don't know by that name: the one it surely is, or a choice
    const sugg = await placeSuggestions(local.locationName);
    const exactKnown = sugg.find((s) => s.name === local.locationName);
    if (exactKnown) { /* a past observation's place, as said */ }
    else if (sugg[0] && sugg[0].score >= 0.9 && (!sugg[1] || sugg[0].score - sugg[1].score >= 0.08)) local.locationName = sugg[0].name;
    else if (sugg.length) {
      return { reply: `לא מצאתי מקום בשם "${local.locationName}". האם התכוונת לאחד מאלה?`, active, undoable: false, choosePlace: { said: local.locationName, options: sugg.map((s) => s.name), command: text } };
    }
  }
  if (local) return applyInterpretation(local, text, species, locations, active);
  const nowIso = new Date().toISOString();
  const state = active
    ? `תצפית פעילה: מקום "${active.locationName || 'לא צוין'}", נפתחה ב-${timeOf(active.startTime || active.dateTime)} (לפני ${fmtDuration(minutesBetween(active.startTime || active.dateTime, nowIso))}). מינים עד עכשיו: ${speciesSummary(active)}.`
    : 'אין כרגע תצפית פעילה.';
  const prompt = `עכשיו: ${new Date().toLocaleString('he-IL', { dateStyle: 'full', timeStyle: 'short' })} (${dayOf(nowIso)})
${state}

רשימת המינים:
${species.join(' | ')}

רשימת המקומות:
${locations.map((l) => l.name).join(' | ') || '(אין)'}

מה המשתמש אמר: "${text}"`;
  const it = await geminiJson<Interpretation>(SYSTEM, prompt, SCHEMA);
  return applyInterpretation(it, text, species, locations, active, state);
}

async function applyInterpretation(it: Interpretation, text: string, species: string[], locations: LocationRow[], active: Observation | null, state = ''): Promise<AssistantResult> {
  const known = new Set(species);

  switch (it.action) {
    case 'open': {
      const said = (it.locationName || '').trim();
      // "במקום הזה", "כאן" (also as Gemini heard it) means where the user stands
      const name = HERE_RE.test(said) || /(?:^|\s)(?:ה?מקום|ה?מיקום)\s+(?:הזה|הנוכחי|שלי)/.test(said) ? '' : said;
      const steps: typeof undoStack = [];
      const lines: string[] = [];
      // One already open, started in the last 3 hours and here (or at the
      // place named): keep going in it — never a second open observation.
      if (active && !it.fresh) {
        const startMs = new Date(active.startTime || active.dateTime).getTime();
        const samePlace = !name || name === active.locationName;
        let near = true;
        if (samePlace && !name && active.lat != null && active.lng != null) {
          const gps = await currentPosition(4000);
          near = !gps || metersBetween(gps, { lat: active.lat, lng: active.lng }) <= 2000;
        }
        if (Date.now() - startMs < 3 * 3_600_000 && samePlace && near) {
          const before = clone(active);
          const next = { ...active, entries: entriesOf(active).map((e) => ({ ...e })) };
          const added = it.entries?.length ? applyEntries(next.entries, it.entries, known) : [];
          if (added.length) { await saveObservation(next); undoStack = [{ id: next.id, before, after: next.updatedAt }]; undoAt = Date.now(); }
          lines.push(`התצפית ב${active.locationName || 'מקום הזה'} כבר פתוחה (מ-${timeOf(active.startTime || active.dateTime)}) — ממשיכים בה. לפתיחת אחרת אמרו "תצפית חדשה".`);
          if (added.length) lines.push(added.join(' · '));
          if (it.unheard) lines.push(`לא זיהיתי ציפור ב"${it.unheard}" — אמרו את שמה שוב.`);
          return { reply: lines.join('\n'), active: added.length ? next : active, undoable: added.length > 0, opened: true };
        }
      }
      if (active) {
        const before = clone(active);
        const closed = await closeObservation(active);
        await saveObservation(closed);
        steps.push({ id: active.id, before, after: closed.updatedAt });
        lines.push(`התצפית ב${active.locationName || 'מקום הקודם'} נסגרה (${fmtDuration(closed.durationMinutes ?? 0)}).`);
      }
      const obs = await openObservation(name, locations);
      const added = it.entries?.length ? applyEntries(obs.entries, it.entries, known) : [];
      await saveObservation(obs);
      if (obs.locationName === HERE_NAME && obs.lat != null && obs.lng != null) nameFromMapLater(obs.id, { lat: obs.lat, lng: obs.lng });
      steps.push({ id: obs.id, before: null, after: obs.updatedAt });
      undoStack = steps;
      undoAt = Date.now();
      const place = obs.locationName;
      lines.push(`נפתחה תצפית${place ? ` ב${place}` : ''} בשעה ${timeOf(obs.startTime!)}${obs.lat == null ? ' (בלי נקודת מיקום — לא התקבל GPS)' : ''}.`);
      if (added.length) lines.push(added.join(' · '));
      if (it.unheard) lines.push(`לא זיהיתי ציפור ב"${it.unheard}" — אמרו את שמה שוב.`);
      // The Android app records its route right away (lib/active-tracking.ts).
      const tracking = await startRouteFor(obs);
      if (tracking === 'on') lines.push('המסלול מוקלט.');
      else if (tracking === 'denied') lines.push('המסלול לא מוקלט — צריך לאשר לאפליקציה גישה למיקום.');
      if (!name && obs.lat == null) lines.push('לא נקלט מיקום ולא נאמר שם מקום — אפשר להשלים בעריכת התצפית.');
      return { reply: lines.join('\n'), active: obs, undoable: true, opened: true };
    }
    case 'add': {
      if (!active) return applyInterpretation({ ...it, action: 'open', locationName: '' }, text, species, locations, null, state);
      const before = clone(active);
      const next = { ...active, entries: entriesOf(active).map((e) => ({ ...e })) };
      const done = applyEntries(next.entries, it.entries ?? [], known);
      if (!done.length) return { reply: it.reply || 'לא זיהיתי ציפורים להוסיף.', active, undoable: false };
      await saveObservation(next);
      undoStack = [{ id: next.id, before, after: next.updatedAt }];
      undoAt = Date.now();
      return { reply: `${done.join(' · ')}\nסה״כ בתצפית: ${speciesSummary(next)}`, active: next, undoable: true };
    }
    case 'close':
      return closeActiveObservation();
    case 'query':
      return { reply: await answerQuestion(text, it.query ?? {}), active, undoable: false };
    case 'answer':
      return { reply: plainText(it.reply || state), active, undoable: false };
    default:
      return { reply: it.reply || 'לא הבנתי. אפשר לנסות שוב, למשל: "תוסיף 2 חיוואים".', active, undoable: false };
  }
}
