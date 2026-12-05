/* lib/widgets.ts — feeds the Android app's home-screen widgets.
 *
 * The widgets (android/app/src/main/java/io/github/ohadavraham85/birds/widgets)
 * can't run the app's code, so the app hands them a ready-to-show snapshot —
 * the texts already in Hebrew, plus a small picture for "ציפור היום" —
 * through a tiny native plugin ("BirdsWidgets"), whenever the data changes
 * and when the app goes to the background. Nothing here runs in a browser. */

import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from './native';
import { entriesOf, entryImages } from './observation';
import { getImageObjectUrl } from './media';
import { getSpeciesDetail } from './species-details-cache';
import { computeSpeciesSets, loadSpeciesStatsInput, pickBirdOfDay } from './species-stats';
import { currentPalette } from './theme';
import { renderWidgetMap, nearbyPins, type WidgetMapPin } from './widget-map';
import { getSetting, onDataChanged } from '../db/repository';
import type { Observation, ObservationImage } from '../types';

type BirdPhoto = { img: ObservationImage; obsId: string };

interface BirdsWidgetsPlugin {
  update(options: { snapshot: string; birdImage?: string; mapImage?: string }): Promise<void>;
  providers(): Promise<{ known: WidgetKind[]; placed: Record<WidgetKind, number>; canPin: boolean }>;
  pin(options: { kind: WidgetKind }): Promise<{ ok: boolean }>;
}

export type WidgetKind = 'active' | 'observations' | 'species-list' | 'dashboard' | 'bird' | 'map';

/** The widgets, in the order Settings ← ווידג'טים lists them. */
export const WIDGET_KINDS: { kind: WidgetKind; title: string; desc: string }[] = [
  { kind: 'observations', title: 'התצפיות שלי', desc: 'רשימה נגללת עם כפתור לתצפית חדשה' },
  { kind: 'map', title: 'מפה', desc: 'מפת האזור, עם כפתור להוספת מיקום' },
  { kind: 'active', title: 'תצפית פעילה', desc: 'התצפית הפתוחה, עם כפתורים לתצפית חדשה ולעוזר הקולי' },
  { kind: 'species-list', title: 'רשימת המינים', desc: 'עברית ואנגלית, עם כפתור חיפוש' },
  { kind: 'dashboard', title: 'דשבורד', desc: 'המספרים של השנה והחודש' },
  { kind: 'bird', title: 'ציפור היום', desc: 'מין אחר בכל יום, עם התמונה שלך שלו' },
];

export const widgetProviders = (): ReturnType<BirdsWidgetsPlugin['providers']> => BirdsWidgets.providers();
export const pinWidget = (kind: WidgetKind): Promise<{ ok: boolean }> => BirdsWidgets.pin({ kind });
const BirdsWidgets = registerPlugin<BirdsWidgetsPlugin>('BirdsWidgets');

/** What every widget shows; the native side only lays these texts out. */
export interface WidgetSnapshot {
  active: { id: string; title: string; subtitle: string; species: string } | null;
  bird: { name: string; en: string; line: string } | null;
  /** "התצפיות שלי" — newest first; an ongoing one is marked. */
  observations: { id: string; title: string; when: string; species: string; active: boolean }[];
  /** "רשימת המינים" — the species seen, most recently seen first, then the
   * rest of the list. */
  speciesList: { name: string; en: string; badge: string; seen: boolean }[];
  speciesCount: string;
  /** "מפה" — the caption under the map picture. */
  map: { caption: string };
  /** "דשבורד" — six number tiles and a line under them. */
  dashboard: { title: string; tiles: { value: string; label: string }[]; footer: string };
  updated: string;
  /** The app's current color set, so the widgets match it. */
  theme: { card: string; text: string; accent: string; accent2: string; dark: boolean };
}

const time = (iso: string): string => new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });

function whenLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  const same = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
  if (same(d, today)) return `היום ${time(iso)}`;
  if (same(d, yesterday)) return `אתמול ${time(iso)}`;
  return d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' });
}

function speciesLine(o: Observation, max = 4): string {
  const list = entriesOf(o).filter((e) => e.species);
  if (!list.length) return 'עדיין אין מינים';
  const shown = list.slice(0, max).map((e) => (e.quantity > 1 ? `${e.species} ×${e.quantity}` : e.species)).join(', ');
  return list.length > max ? `${shown} ועוד ${list.length - max}` : shown;
}

const shortDate = (iso: string): string => new Date(iso).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' });

/** Most recent sighting and count per species. */
function sightings(observations: Observation[]): Map<string, { count: number; last: string }> {
  const out = new Map<string, { count: number; last: string }>();
  for (const o of observations) {
    for (const name of new Set(entriesOf(o).map((e) => e.species).filter(Boolean))) {
      const cur = out.get(name);
      if (!cur) out.set(name, { count: 1, last: o.dateTime });
      else { cur.count++; if (o.dateTime > cur.last) cur.last = o.dateTime; }
    }
  }
  return out;
}

function speciesListFor(all: string[], seen: Map<string, { count: number; last: string }>): WidgetSnapshot['speciesList'] {
  const seenNames = [...seen.keys()].sort((a, b) => (seen.get(a)!.last < seen.get(b)!.last ? 1 : -1));
  const seenSet = new Set(seenNames);
  const en = (name: string): string => getSpeciesDetail(name).en || '';
  return [
    ...seenNames.map((name) => {
      const s = seen.get(name)!;
      return { name, en: en(name), seen: true, badge: `${s.count}× · ${shortDate(s.last)}` };
    }),
    ...all.filter((n) => !seenSet.has(n)).map((name) => ({ name, en: en(name), seen: false, badge: 'לא נצפה' })),
  ];
}

function dashboardFor(observations: Observation[], liferCount: number, seenCount: number): WidgetSnapshot['dashboard'] {
  const now = new Date();
  const year = String(now.getFullYear());
  const month = `${year}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const local = (iso: string): string => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const inYear = observations.filter((o) => local(o.dateTime).startsWith(year));
  const inMonth = inYear.filter((o) => local(o.dateTime) === month);
  const speciesIn = (list: Observation[]): number => new Set(list.flatMap((o) => entriesOf(o).map((e) => e.species).filter(Boolean))).size;
  const latest = observations.reduce<string>((m, o) => (o.dateTime > m ? o.dateTime : m), '');
  let footer = 'עדיין אין תצפיות';
  if (latest) {
    const days = Math.floor((new Date(now.toDateString()).getTime() - new Date(new Date(latest).toDateString()).getTime()) / 86400000);
    footer = days <= 0 ? 'התצפית האחרונה: היום' : days === 1 ? 'התצפית האחרונה: אתמול' : `התצפית האחרונה: לפני ${days} ימים`;
  }
  const monthName = now.toLocaleDateString('he-IL', { month: 'long' });
  return {
    title: `דשבורד · ${year}`,
    tiles: [
      { value: String(inYear.length), label: 'תצפיות השנה' },
      { value: String(speciesIn(inYear)), label: 'מינים השנה' },
      { value: String(inMonth.length), label: `תצפיות ב${monthName}` },
      { value: String(speciesIn(inMonth)), label: `מינים ב${monthName}` },
      { value: String(seenCount), label: 'מינים בסך הכל' },
      { value: String(liferCount), label: 'לייפרים' },
    ],
    footer,
  };
}

export async function buildWidgetSnapshot(): Promise<{ snapshot: WidgetSnapshot; birdPhoto: BirdPhoto | null; mapPins: WidgetMapPin[] }> {
  const input = await loadSpeciesStatsInput();
  const sets = computeSpeciesSets(input);
  const seen = sightings(input.observations);
  const active = input.observations
    .filter((o) => o.status === 'active')
    .sort((a, b) => ((a.startTime || a.dateTime) < (b.startTime || b.dateTime) ? 1 : -1))[0];
  const birdName = pickBirdOfDay(input.speciesList);
  let birdPhoto: BirdPhoto | null = null;
  let birdSeen = 0;
  if (birdName) {
    for (const o of input.observations) {
      const entry = entriesOf(o).find((e) => e.species === birdName);
      if (!entry) continue;
      birdSeen++;
      const img = entryImages(entry)[0];
      if (img && !birdPhoto) birdPhoto = { img, obsId: o.id };
    }
  }
  const snapshot: WidgetSnapshot = {
    active: active ? {
      id: active.id,
      title: active.locationName || 'תצפית פעילה',
      subtitle: `מ-${time(active.startTime || active.dateTime)} · ${entriesOf(active).filter((e) => e.species).length} מינים`,
      species: speciesLine(active),
    } : null,
    bird: birdName ? {
      name: birdName,
      en: getSpeciesDetail(birdName).en,
      line: birdSeen ? `נצפה ${birdSeen === 1 ? 'פעם אחת' : `${birdSeen} פעמים`}` : 'עוד לא נצפה',
    } : null,
    observations: [...input.observations]
      .sort((a, b) => (a.status === 'active') !== (b.status === 'active') ? (a.status === 'active' ? -1 : 1) : (a.dateTime < b.dateTime ? 1 : -1))
      .slice(0, 60)
      .map((o) => ({ id: o.id, title: o.locationName || 'ללא מיקום', when: o.status === 'active' ? `פעילה · מ-${time(o.startTime || o.dateTime)}` : whenLabel(o.dateTime), species: speciesLine(o, 3), active: o.status === 'active' })),
    speciesList: speciesListFor(sets.all, seen),
    speciesCount: `${sets.seen.length} מתוך ${sets.all.length}`,
    dashboard: dashboardFor(input.observations, sets.lifers.length, sets.seen.length),
    map: { caption: '' },
    updated: `עודכן ${time(new Date().toISOString())}`,
    theme: (({ card, text, accent, accent2, dark }) => ({ card, text, accent, accent2, dark }))(currentPalette()),
  };
  // the map: the open observation (else the latest one placed), places seen
  // nearby and saved places
  const pointOf = (o: Observation): { lat: number; lng: number } | null =>
    o.lat != null && o.lng != null && (o.lat !== 0 || o.lng !== 0) ? { lat: o.lat, lng: o.lng } : input.locationPoints.get(o.locationName) ?? null;
  const placed = [...input.observations].filter((o) => pointOf(o)).sort((a, b) => (a.dateTime < b.dateTime ? 1 : -1));
  const focusObs = (active && pointOf(active) ? active : null) ?? placed[0] ?? null;
  const mapPins: WidgetMapPin[] = [];
  if (focusObs) {
    mapPins.push({ ...pointOf(focusObs)!, kind: 'focus' });
    const seenAt = new Set<string>();
    for (const o of placed) {
      if (o === focusObs) continue;
      const p = pointOf(o)!;
      const key = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
      if (!seenAt.has(key)) { seenAt.add(key); mapPins.push({ ...p, kind: 'obs' }); }
    }
    for (const p of input.locationPoints.values()) mapPins.push({ ...p, kind: 'place' });
    const near = nearbyPins(mapPins);
    const places = near.filter((p) => p.kind !== 'place').length;
    snapshot.map.caption = `${focusObs === active ? 'תצפית פעילה' : 'אחרונה'}: ${focusObs.locationName || 'ללא שם'}${focusObs === active ? '' : ` · ${whenLabel(focusObs.dateTime)}`}${places > 1 ? ` · ${places} מקומות באזור` : ''}`;
  }
  return { snapshot, birdPhoto, mapPins };
}

/** A small square JPEG (base64, no prefix) of the photo, for the widget. */
async function thumbnailBase64(img: ObservationImage, obsId: string, size = 320): Promise<string | undefined> {
  const url = await getImageObjectUrl(img, obsId);
  if (!url) return undefined;
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.82).replace(/^data:[^,]*,/, '');
}

let lastBirdKey = '';
let lastMapKey = '';

async function push(): Promise<void> {
  const { snapshot, birdPhoto, mapPins } = await buildWidgetSnapshot();
  // The map needs tiles from the internet — redraw it only when its pins,
  // colors or map style changed (and keep the old picture when offline).
  const mapKey = JSON.stringify([nearbyPins(mapPins).map((p) => [p.lat.toFixed(4), p.lng.toFixed(4), p.kind]), snapshot.theme.accent, await getSetting('mapLayerSatellite', true)]);
  let mapImage: string | undefined;
  if (mapKey !== lastMapKey) {
    mapImage = mapPins.length ? (await renderWidgetMap(mapPins, snapshot.theme.accent).catch(() => null)) ?? undefined : '';
    if (mapImage !== undefined) lastMapKey = mapKey;
  }
  // The picture changes once a day at most — don't re-encode it every time.
  const birdKey = birdPhoto ? `${snapshot.bird?.name}|${birdPhoto.img.localId}` : '';
  let birdImage: string | undefined;
  if (birdKey !== lastBirdKey) {
    birdImage = birdPhoto ? await thumbnailBase64(birdPhoto.img, birdPhoto.obsId).catch(() => undefined) : '';
    lastBirdKey = birdKey;
  }
  await BirdsWidgets.update({ snapshot: JSON.stringify(snapshot), ...(birdImage !== undefined ? { birdImage } : {}), ...(mapImage !== undefined ? { mapImage } : {}) });
}

/** Keeps the widgets current while the app runs: on start, after every data
 * change (debounced) and when the app goes to the background. */
let scheduleWidgets: (delay?: number) => void = () => undefined;

/** Redraw the widgets now (after a change that doesn't fire onDataChanged,
 * e.g. a saved place). */
export function refreshWidgets(): void {
  scheduleWidgets(300);
}

export function startWidgetSync(): void {
  if (!isNativeApp()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = scheduleWidgets = (delay = 1500): void => {
    clearTimeout(timer);
    timer = setTimeout(() => { void push().catch((err: unknown) => console.warn('widgets', err)); }, delay);
  };
  schedule(500);
  onDataChanged(() => schedule());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') schedule(0); });
}
