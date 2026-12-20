/* lib/voice-float.ts — the voice assistant in its own small floating window
 * over the phone's home screen (android VoiceFloatActivity), opened by the
 * widgets' and notifications' voice buttons. Only the assistant is drawn:
 *
 *  - it starts listening as soon as it shows;
 *  - "תפתח תצפית" opens one right now, at where you stand (the place is
 *    named from your saved places, past observations or the map), starts
 *    the route, and listens again for what you saw;
 *  - saying birds with nothing open opens an observation here for them;
 *  - drag the handle to move the window, ✕ hides it, ⤢ opens the app. */

import { escapeHtml } from './markdown';
import { icon, geminiIcon, hydrateIcons } from './icons';
import { startDictation, stopDictation, isDictating, VoicePopup } from './voice-dictation';
import { runCommand, getActiveObservation, canUndo, undoLast, closeActiveObservation } from './voice-assistant';
import { obsTimersHtml } from './voice-assistant-modal';
import { entriesOf } from './observation';
import { onDataChanged } from '../db/repository';
import type { Observation } from '../types';

export async function isVoiceFloat(): Promise<boolean> {
  try { return (await VoicePopup.floatInfo()).floating; } catch { return false; }
}

let root: HTMLElement;
let active: Observation | null = null;
let routeLine = '';
let busy = false;
let lastSaid = '';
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

function speciesLine(o: Observation): string {
  const list = entriesOf(o).filter((e) => e.species);
  return list.length ? list.map((e) => (e.quantity > 1 ? `${e.species} ×${e.quantity}` : e.species)).join(', ') : 'עדיין אין מינים';
}

function render(): void {
  root.innerHTML = `
    <div class="vf-card" dir="rtl">
      <div class="vf-head" id="vf-drag">
        <span class="vf-grip" aria-hidden="true"></span>
        <span class="vf-title">${geminiIcon()} עוזר קולי</span>
        <button type="button" class="vf-icon-btn" id="vf-app" title="פתיחת האפליקציה" aria-label="פתיחת האפליקציה">${icon('openOut')}</button>
        <button type="button" class="vf-icon-btn" id="vf-close" title="סגירה" aria-label="סגירה">${icon('x')}</button>
      </div>
      ${active ? `
        <div class="vf-obs">
          <div class="vf-obs-head"><span class="va-live-dot" aria-hidden="true"></span>
            <b>${escapeHtml(active.locationName || 'תצפית פעילה')}</b></div>
          <div class="vf-species">${escapeHtml(speciesLine(active))}</div>
          ${routeLine ? `<div class="vf-soft">${escapeHtml(routeLine)}</div>` : ''}
          ${obsTimersHtml(active)}
        </div>` : `<div class="vf-obs vf-none">אין תצפית פתוחה</div>`}
      <button type="button" class="vf-mic${isDictating() ? ' on' : ''}" id="vf-mic" ${busy ? 'disabled' : ''}>
        <span class="vf-mic-ico">${icon('mic')}</span>
        <span class="vf-mic-text"><b id="vf-prompt">${isDictating() ? 'מקשיב...' : busy ? 'רגע...' : 'לחצו ודברו'}</b>
          <span class="vf-soft" id="vf-heard">${escapeHtml(active ? HINTS_OPEN : HINTS_NONE)}</span></span>
      </button>
      ${lastReply ? `
        <div class="vf-result${lastError ? ' err' : ''}">
          ${lastSaid ? `<div class="vf-said">״${escapeHtml(lastSaid)}״</div>` : ''}
          <div>${escapeHtml(lastReply).replace(/\n/g, '<br>')}</div>
          ${canUndo() ? '<button type="button" class="btn btn-sm" id="vf-undo">ביטול הפעולה</button>' : ''}
        </div>` : ''}
      <form class="vf-type" id="vf-form">
        <input type="text" id="vf-text" placeholder="או כתבו כאן..." autocomplete="off">
        <button type="submit" class="btn btn-primary btn-sm">שליחה</button>
      </form>
      ${active ? `<div class="vf-actions">
        <button type="button" class="btn btn-sm" id="vf-open-obs">${icon('journal')} לתצפית</button>
        <button type="button" class="btn btn-sm" id="vf-close-obs">${icon('check')} סגירת התצפית</button>
      </div>` : ''}
    </div>`;
  hydrateIcons(root);
  wire();
  fitWindow();
}

function fitWindow(): void {
  requestAnimationFrame(() => {
    const card = root.querySelector<HTMLElement>('.vf-card');
    if (card) void VoicePopup.floatResize({ height: Math.ceil(card.getBoundingClientRect().height) + 8 }).catch(() => undefined);
  });
}

async function reload(): Promise<void> {
  active = await getActiveObservation();
  await refreshRoute();
  if (!isDictating()) render();
}

async function run(text: string): Promise<void> {
  busy = true;
  lastSaid = text;
  render();
  try {
    const r = await runCommand(text);
    lastReply = r.reply;
    lastError = false;
    active = r.active;
    await refreshRoute();
    busy = false;
    render();
    // just opened — go straight on to the birds
    if (r.opened) setTimeout(() => listen(), 700);
  } catch (err) {
    lastReply = (err as Error).message || 'משהו השתבש.';
    lastError = true;
    busy = false;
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
      if (said) void run(said);
      else render();
    },
  }, { prompt: active ? HINTS_OPEN : HINTS_NONE });
  render();
}

function wire(): void {
  root.querySelector('#vf-mic')!.addEventListener('click', () => { if (isDictating()) stopDictation(); else listen(); });
  root.querySelector('#vf-close')!.addEventListener('click', () => { if (isDictating()) stopDictation(); void VoicePopup.floatClose(); });
  root.querySelector('#vf-app')!.addEventListener('click', () => {
    void VoicePopup.floatOpenApp({ link: active ? `birds://observation?id=${active.id}` : 'birds://home' });
  });
  root.querySelector('#vf-open-obs')?.addEventListener('click', () => {
    if (active) void VoicePopup.floatOpenApp({ link: `birds://observation?id=${active.id}` });
  });
  root.querySelector('#vf-close-obs')?.addEventListener('click', () => {
    busy = true; render();
    void closeActiveObservation().then((r) => { lastSaid = ''; lastReply = r.reply; lastError = false; active = null; })
      .finally(() => { busy = false; void reload(); });
  });
  root.querySelector('#vf-undo')?.addEventListener('click', () => {
    void undoLast().then(() => { lastReply = 'הפעולה האחרונה בוטלה.'; lastSaid = ''; }).finally(() => void reload());
  });
  root.querySelector<HTMLFormElement>('#vf-form')!.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = root.querySelector<HTMLInputElement>('#vf-text')!;
    const text = input.value.trim();
    if (text) { input.value = ''; void run(text); }
  });
  // drag the handle to move the window up and down
  const handle = root.querySelector<HTMLElement>('#vf-drag')!;
  handle.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    let lastY = e.screenY;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent): void => {
      const dy = Math.round(ev.screenY - lastY);
      if (Math.abs(dy) < 2) return;
      lastY = ev.screenY;
      void VoicePopup.floatMove({ dy });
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
  // shown (again) from a widget: listen right away
  window.addEventListener('birds:float-shown', () => { lastReply = ''; lastSaid = ''; void reload().then(() => setTimeout(() => listen(), 250)); });
  // the route's distance, every half minute (not while listening or typing)
  setInterval(() => { if (!isDictating() && !busy && document.activeElement?.id !== 'vf-text') void reload(); }, 30000);
  setTimeout(() => listen(), 300);
}
