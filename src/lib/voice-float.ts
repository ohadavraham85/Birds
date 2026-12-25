/* lib/voice-float.ts — the voice assistant in its own small floating window
 * over the phone's home screen (android VoiceFloatActivity), opened by the
 * widgets' and notifications' voice buttons. Only the assistant is drawn:
 *
 *  - it starts listening as soon as it shows;
 *  - "תפתח תצפית" opens one right now, at where you stand (the place is
 *    named from your saved places, past observations or the map), starts
 *    the route, and listens again for what you saw;
 *  - saying birds with nothing open opens an observation here for them;
 *  - the open observation's species are rows with − / + / remove;
 *  - a place name it doesn't know offers the known places it sounds like;
 *  - drag the top bar to move the window anywhere, ✕ hides it. */

import { escapeHtml } from './markdown';
import { icon, geminiIcon, hydrateIcons } from './icons';
import { startDictation, stopDictation, isDictating, VoicePopup } from './voice-dictation';
import { runCommand, getActiveObservation, listActiveObservations, canUndo, undoLast, closeActiveObservation } from './voice-assistant';
import { closeAtOf, hhmm, extendAutoClose } from './auto-close';
import { hapticDone, hapticError, hapticRecordEnd } from './haptics';
import { entriesOf } from './observation';
import { onDataChanged, saveObservation } from '../db/repository';
import type { Observation } from '../types';

export async function isVoiceFloat(): Promise<boolean> {
  try { return (await VoicePopup.floatInfo()).floating; } catch { return false; }
}

let root: HTMLElement;
let active: Observation | null = null;
let routeLine = '';
let busy = false;
let lastReply = '';
let lastError = false;

const HINTS_NONE = 'אמרו "תפתח תצפית" — או פשוט מה ראיתם, והתצפית תיפתח כאן';
const HINTS_OPEN = 'מה ראיתם? למשל "3 עגורים ונשר"';

async function refreshRoute(): Promise<void> {
  routeLine = '';
  if (!active) return;
  try {
    const { trackingInfo } = await import('./active-tracking');
    const t = await trackingInfo(active.id);
    routeLine = t?.running ? `מסלול מוקלט · ${(t.distance / 1000).toLocaleString('he-IL', { maximumFractionDigits: 2 })} ק״מ` : 'המסלול לא מוקלט';
  } catch { /* not the Android app */ }
}

const hms = (ms: number): string => {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
  return h ? `${h}:${m}:${String(t % 60).padStart(2, '0')}` : `${m}:${String(t % 60).padStart(2, '0')}`;
};

/** The open observation's species — like the form's rows: − / + / remove. */
function speciesRowsHtml(o: Observation): string {
  const list = entriesOf(o).filter((e) => e.species);
  if (!list.length) return '<div class="vf-soft vf-empty">עדיין אין מינים — אמרו מה ראיתם</div>';
  return `<div class="vf-sp-list">${list.map((e) => `
    <div class="vf-sp" data-sp="${escapeHtml(e.species)}">
      <span class="vf-sp-name">${escapeHtml(e.species)}</span>
      <button type="button" class="vf-q" data-q="-1" aria-label="פחות">−</button>
      <b class="vf-sp-qty">${e.quantity}</b>
      <button type="button" class="vf-q" data-q="1" aria-label="עוד">+</button>
      <button type="button" class="vf-q vf-q-del" data-q="del" aria-label="הסרה">${icon('trash')}</button>
    </div>`).join('')}</div>`;
}

function render(): void {
  const listening = isDictating();
  const startMs = active ? new Date(active.startTime || active.dateTime).getTime() : 0;
  const closeAt = active ? closeAtOf(active) : 0;
  root.innerHTML = `
    <div class="vf-card" dir="rtl">
      <div class="vf-head" id="vf-drag">
        <span class="vf-grip" aria-hidden="true"></span>
        <span class="vf-title">${active ? `<span class="va-live-dot" aria-hidden="true"></span>${escapeHtml(active.locationName || 'תצפית פעילה')}` : `${geminiIcon()} עוזר קולי`}</span>
        <button type="button" class="vf-icon-btn" id="vf-more" title="עוד" aria-label="עוד">${icon('list')}</button>
        <button type="button" class="vf-icon-btn" id="vf-close" title="סגירה" aria-label="סגירה">${icon('x')}</button>
      </div>
      ${active ? `
        <div class="vf-timers">
          <span title="זמן בתצפית">${icon('clock')} <b data-vf-up="${startMs}">${hms(Date.now() - startMs)}</b></span>
          <span class="vf-down${closeAt - Date.now() < 10 * 60_000 ? ' soon' : ''}" title="נסגרת ב-${hhmm(closeAt)}">נסגרת בעוד <b data-vf-down="${closeAt}">${hms(closeAt - Date.now())}</b></span>
          <button type="button" class="vf-chip" id="vf-extend">+שעה</button>
          ${routeLine ? `<span class="vf-route">${escapeHtml(routeLine)}</span>` : ''}
        </div>
        ${others.length ? `<div class="vf-others">${icon('alert')} פתוחות גם: ${others.map((o) => escapeHtml(o.locationName || 'ללא מקום')).join(', ')}</div>` : ''}
        ${speciesRowsHtml(active)}` : ''}
      ${choice ? `
        <div class="vf-choose">
          <div class="vf-soft">לא מצאתי "${escapeHtml(choice.said)}". התכוונת ל:</div>
          ${choice.options.map((o) => `<button type="button" class="vf-place" data-place="${escapeHtml(o)}">${icon('pin')} ${escapeHtml(o)}</button>`).join('')}
          <button type="button" class="vf-place vf-place-as" data-place="${escapeHtml(choice.said)}">${icon('plus')} מקום חדש: "${escapeHtml(choice.said)}"</button>
        </div>` : ''}
      <div class="vf-mic-row">
        <button type="button" class="vf-mic${listening ? ' on' : ''}" id="vf-mic" ${busy ? 'disabled' : ''} aria-label="${listening ? 'עצירה' : 'דברו'}">${icon('mic')}</button>
        <div class="vf-mic-text">
          <b>${listening ? 'מקשיב...' : busy ? 'רגע...' : choice ? 'בחרו מקום, או אמרו שוב' : 'לחצו ודברו'}</b>
          <span class="vf-soft${lastError && !listening && !busy ? ' vf-err' : ''}" id="vf-heard">${escapeHtml(busy && pending ? `״${pending}״` : lastReply && !listening ? lastReply.split('\n')[0]! : active ? HINTS_OPEN : HINTS_NONE)}</span>
        </div>
      </div>
      <div class="vf-extra"${moreOpen ? '' : ' hidden'}>
        <form class="vf-type" id="vf-form">
          <input type="text" id="vf-text" placeholder="או כתבו כאן..." autocomplete="off">
          <button type="submit" class="btn btn-primary btn-sm">שליחה</button>
        </form>
        <div class="vf-actions">
          <button type="button" class="btn btn-sm" id="vf-app">${icon('openOut')} ${active ? 'לתצפית' : 'לאפליקציה'}</button>
          ${active ? `<button type="button" class="btn btn-sm" id="vf-close-obs">${icon('check')} סגירת התצפית</button>` : ''}
        </div>
        ${canUndo() ? '<button type="button" class="btn btn-sm vf-undo" id="vf-undo">ביטול הפעולה האחרונה</button>' : ''}
      </div>
    </div>`;
  hydrateIcons(root);
  wire();
  fitWindow();
}

let moreOpen = false;
let choice: { said: string; options: string[]; command: string } | null = null;

function fitWindow(): void {
  requestAnimationFrame(() => {
    // the card plus the room left around it for its shadow
    void VoicePopup.floatResize({ height: Math.ceil(root.offsetHeight) }).catch(() => undefined);
  });
}

/** Other open observations besides the one shown (there should be only one). */
let others: Observation[] = [];

async function reload(): Promise<void> {
  const all = await listActiveObservations();
  active = all[0] ?? null;
  others = all.slice(1);
  await refreshRoute();
  if (!isDictating()) render();
}

/** What was heard, shown while it's being carried out. */
let pending = '';

async function run(text: string, opts: { placeAsSaid?: string } = {}): Promise<void> {
  busy = true;
  pending = text;
  
  render();
  try {
    // a stuck step (Gemini, GPS) must not leave the window on "רגע..." forever
    const r = await Promise.race([
      runCommand(text, opts),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('לקח יותר מדי זמן — נסו שוב')), 20000)),
    ]);
    if (r.choosePlace) hapticRecordEnd(); else hapticDone();
    lastReply = r.reply;
    lastError = false;
    active = r.active;
    choice = r.choosePlace ?? null;
    await refreshRoute();
    busy = false;
    pending = '';
    render();
    // just opened — go straight on to the birds
    if (r.opened) setTimeout(() => listen(), 700);
  } catch (err) {
    hapticError();
    lastReply = (err as Error).message || 'משהו השתבש.';
    lastError = true;
    busy = false;
    pending = '';
    render();
  }
}

function listen(): void {
  if (isDictating() || busy) return;
  let heard = '';
  startDictation({
    onInterim: (t) => { const el = root.querySelector('#vf-heard'); if (el && t) el.textContent = t; },
    onFinal: (t) => { heard = t; const el = root.querySelector('#vf-heard'); if (el) el.textContent = t; },
    onError: (msg) => { lastReply = msg; lastError = true; },
    onEnd: () => {
      const said = heard.trim();
      if (!said) { render(); return; }
      // a place picked by voice from the suggestions
      if (choice) {
        const pick = choice.options.find((o) => said.includes(o) || o.includes(said));
        if (pick) { const cmd = choice.command; choice = null; void run(cmd, { placeAsSaid: pick }); return; }
        choice = null;
      }
      void run(said);
    },
  }, { prompt: active ? HINTS_OPEN : HINTS_NONE });
  render();
}

/** − / + / remove on a species row, saved like any edit. */
async function changeQty(species: string, q: string): Promise<void> {
  const o = await getActiveObservation();
  if (!o) return;
  const entries = entriesOf(o).map((e) => ({ ...e }));
  const i = entries.findIndex((e) => e.species === species);
  if (i < 0) return;
  if (q === 'del') entries.splice(i, 1);
  else entries[i]!.quantity = Math.max(1, entries[i]!.quantity + Number(q));
  active = await saveObservation({ ...o, entries, updatedAt: new Date().toISOString() });
  render();
}

function wire(): void {
  root.querySelector('#vf-mic')!.addEventListener('click', () => { if (isDictating()) stopDictation(); else listen(); });
  root.querySelector('#vf-close')!.addEventListener('click', () => { if (isDictating()) stopDictation(); void VoicePopup.floatClose(); });
  root.querySelector('#vf-more')!.addEventListener('click', () => { moreOpen = !moreOpen; render(); });
  root.querySelector('#vf-app')?.addEventListener('click', () => {
    void VoicePopup.floatOpenApp({ link: active ? `birds://observation?id=${active.id}` : 'birds://home' });
  });
  root.querySelector('#vf-extend')?.addEventListener('click', () => {
    if (active) void extendAutoClose(active.id, 60 * 60_000).then(() => reload());
  });
  root.querySelectorAll<HTMLButtonElement>('.vf-q').forEach((b) => b.addEventListener('click', () => {
    const sp = b.closest<HTMLElement>('.vf-sp')?.dataset.sp;
    if (sp) void changeQty(sp, b.dataset.q!);
  }));
  root.querySelectorAll<HTMLButtonElement>('.vf-place').forEach((b) => b.addEventListener('click', () => {
    if (!choice) return;
    const cmd = choice.command;
    choice = null;
    void run(cmd, { placeAsSaid: b.dataset.place! });
  }));
  root.querySelector('#vf-close-obs')?.addEventListener('click', () => {
    busy = true; render();
    void closeActiveObservation().then((r) => { lastReply = r.reply; lastError = false; active = null; })
      .finally(() => { busy = false; void reload(); });
  });
  root.querySelector('#vf-undo')?.addEventListener('click', () => {
    void undoLast().then((r) => { lastReply = r.error ?? 'הפעולה האחרונה בוטלה.'; lastError = !!r.error; }).finally(() => void reload());
  });
  root.querySelector<HTMLFormElement>('#vf-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = root.querySelector<HTMLInputElement>('#vf-text')!;
    const text = input.value.trim();
    if (text) { input.value = ''; void run(text); }
  });
  // drag the top bar to move the window anywhere: the finger's spot in the
  // card stays put, so each move is measured from where it was pressed
  const handle = root.querySelector<HTMLElement>('#vf-drag')!;
  handle.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const ax = e.clientX;
    const ay = e.clientY;
    let inFlight = false;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent): void => {
      const dx = Math.round(ev.clientX - ax);
      const dy = Math.round(ev.clientY - ay);
      if (inFlight || (Math.abs(dx) < 2 && Math.abs(dy) < 2)) return;
      inFlight = true;
      void VoicePopup.floatMove({ dx, dy }).finally(() => { inFlight = false; });
    };
    const up = (): void => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

/** Draws the floating assistant instead of the app, and starts listening. */
export async function bootVoiceFloat(): Promise<void> {
  document.documentElement.classList.add('voice-float');
  root = document.createElement('div');
  root.id = 'voice-float-root';
  document.body.appendChild(root);
  await reload();
  onDataChanged(() => { if (!busy) void reload(); });
  // keep the top-of-screen notifications in line with every open observation
  void import('./active-tracking').then((t) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = (): void => { clearTimeout(timer); timer = setTimeout(() => { void t.refreshActiveObservation().catch(() => undefined); }, 800); };
    onDataChanged(refresh);
    refresh();
  });
  // shown (again) from a widget: listen right away
  window.addEventListener('birds:float-shown', () => { lastReply = ''; void reload().then(() => setTimeout(() => listen(), 250)); });
  // the route's distance, every half minute (not while listening or typing)
  setInterval(() => { if (!isDictating() && !busy && document.activeElement?.id !== 'vf-text') void reload(); }, 30000);
  // the two clocks tick every second
  setInterval(() => {
    const now = Date.now();
    root.querySelectorAll<HTMLElement>('[data-vf-up]').forEach((el) => { el.textContent = hms(now - Number(el.dataset.vfUp)); });
    root.querySelectorAll<HTMLElement>('[data-vf-down]').forEach((el) => {
      el.textContent = hms(Number(el.dataset.vfDown) - now);
      el.parentElement?.classList.toggle('soon', Number(el.dataset.vfDown) - now < 10 * 60_000);
    });
  }, 1000);
  setTimeout(() => listen(), 300);
}
