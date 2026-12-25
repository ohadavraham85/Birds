/* lib/voice-assistant-modal.ts — the voice assistant's window: the active
 * ongoing observation at the top, the conversation in the middle, and a mic
 * button + text box at the bottom. Each sentence goes to
 * lib/voice-assistant.ts's runCommand(); speech-to-text is the browser's own
 * (lib/voice-dictation.ts), so typing works too where the mic doesn't. */

import { showModal, toast } from './ui';
import { hapticDone, hapticError } from './haptics';
import { escapeHtml } from './markdown';
import { icon, geminiIcon } from './icons';
import { startDictation, stopDictation, isDictating, isVoiceDictationSupported } from './voice-dictation';
import { hasGeminiKey, syncGeminiKey } from './gemini';
import { runCommand, getActiveObservation, closeActiveObservation, undoLast, canUndo, fmtDuration, type AssistantResult } from './voice-assistant';
import { entriesOf } from './observation';
import { navigate } from '../main';
import { isNativeApp } from './native';
import { closeAtOf, hhmm, extendAutoClose } from './auto-close';
import { trackingInfo, startObservationTracking, stopObservationTracking } from './active-tracking';
import { fmtDistance } from './gps-track';
import type { Observation } from '../types';

const EXAMPLES = ['תפתח תצפית בנחל תבור', 'תוסיף 2 חיוואים', 'ראיתי עוד כוס חורבות', 'סגור תצפית', 'מתי ראיתי נשר מקראי בתקופה האחרונה?'];

/** Takes the key pasted on another device first (lib/gemini.ts's syncGeminiKey). */
export function openVoiceAssistant(options: { listen?: boolean } = {}): void {
  void syncGeminiKey().then(() => showVoiceAssistant(options.listen ?? false));
}

/** listen: start the microphone right away (the voice-assistant widget). */
function showVoiceAssistant(listen: boolean): void {
  const wrap = document.createElement('div');
  wrap.className = 'va';
  if (!hasGeminiKey()) {
    wrap.innerHTML = `
      <h3>${geminiIcon()} עוזר קולי</h3>
      <p>כדי שהעוזר יעבוד צריך מפתח Gemini אישי (חינמי). מוסיפים אותו פעם אחת בהגדרות ← עוזר קולי.</p>
      <div class="modal-actions">
        <button type="button" class="btn btn-primary" id="va-settings">${icon('gear')} להגדרות</button>
        <button type="button" class="btn" id="va-close">סגירה</button>
      </div>`;
    const close = showModal(wrap);
    wrap.querySelector('#va-settings')!.addEventListener('click', () => { close(); navigate('settings', { settingsCategory: 'assistant' }); });
    wrap.querySelector('#va-close')!.addEventListener('click', close);
    return;
  }

  const micSupported = isVoiceDictationSupported();
  wrap.innerHTML = `
    <h3>${geminiIcon()} עוזר קולי</h3>
    <div class="va-session" id="va-session"></div>
    <div class="va-log" id="va-log">
      <p class="hint va-examples">אפשר לומר למשל:<br>${EXAMPLES.map((e) => `<span class="va-example">"${escapeHtml(e)}"</span>`).join('<br>')}</p>
    </div>
    <form class="va-input" id="va-form">
      ${micSupported ? `<button type="button" class="btn btn-icon va-mic" id="va-mic" title="דיבור" aria-label="דיבור">${icon('mic')}</button>` : ''}
      <input type="text" id="va-text" placeholder="${micSupported ? 'מדברים או כותבים כאן...' : 'כותבים כאן...'}" autocomplete="off">
      <button type="submit" class="btn btn-primary" id="va-send">שליחה</button>
    </form>
    <div class="modal-actions">
      <button type="button" class="btn" id="va-undo" hidden>${icon('refresh')} ביטול הפעולה האחרונה</button>
      <button type="button" class="btn" id="va-close">סגירה</button>
    </div>`;
  const closeModal = showModal(wrap);

  const sessionEl = wrap.querySelector<HTMLElement>('#va-session')!;
  const logEl = wrap.querySelector<HTMLElement>('#va-log')!;
  const form = wrap.querySelector<HTMLFormElement>('#va-form')!;
  const textEl = wrap.querySelector<HTMLInputElement>('#va-text')!;
  const sendBtn = wrap.querySelector<HTMLButtonElement>('#va-send')!;
  const micBtn = wrap.querySelector<HTMLButtonElement>('#va-mic');
  const undoBtn = wrap.querySelector<HTMLButtonElement>('#va-undo')!;
  let active: Observation | null = null;
  let busy = false;

  function renderSession(): void {
    if (!active) {
      sessionEl.innerHTML = '<p class="hint va-no-session">אין תצפית פעילה.</p>';
      return;
    }
    const start = active.startTime || active.dateTime;
    const minutes = Math.max(0, Math.round((Date.now() - new Date(start).getTime()) / 60000));
    const list = entriesOf(active).filter((e) => e.species);
    sessionEl.innerHTML = `
      <div class="va-session-card">
        <div class="va-session-head">
          <span class="va-live-dot" aria-hidden="true"></span>
          <strong>${escapeHtml(active.locationName || 'תצפית פעילה')}</strong>
          <span class="va-session-time">מ-${new Date(start).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })} · ${fmtDuration(minutes)}</span>
        </div>
        <div class="va-session-species">${list.length
          ? list.map((e) => `<span class="va-chip">${escapeHtml(e.species)}${e.quantity > 1 ? ` ×${e.quantity}` : ''}</span>`).join('')
          : '<span class="hint">עדיין אין מינים</span>'}</div>
        ${isNativeApp() ? `<div class="va-track-row"><span class="hint" id="va-track-text">…</span><button type="button" class="btn btn-sm" id="va-track-btn" hidden></button></div>` : ''}
        <div class="va-session-actions">
          <button type="button" class="btn btn-sm" id="va-open-obs">${icon('journal')} פתיחת התצפית</button>
          <button type="button" class="btn btn-sm btn-primary" id="va-close-obs">${icon('check')} סגירת תצפית</button>
        </div>
      </div>`;
    void renderTrack(active.id);
  }

  /** The Android app records the open observation's route in the background. */
  let trackRunning = false;
  async function renderTrack(obsId: string): Promise<void> {
    const info = await trackingInfo(obsId).catch(() => null);
    const text = sessionEl.querySelector<HTMLElement>('#va-track-text');
    const btn = sessionEl.querySelector<HTMLButtonElement>('#va-track-btn');
    if (!info || !text || !btn || active?.id !== obsId) return;
    trackRunning = info.running;
    text.textContent = info.running ? `המסלול מוקלט · ${fmtDistance(info.distance)}` : 'המסלול לא מוקלט';
    btn.textContent = info.running ? 'עצירת המסלול' : 'הקלטת מסלול';
    btn.hidden = false;
  }

  function addBubble(text: string, who: 'user' | 'bot' | 'error'): void {
    logEl.querySelector('.va-examples')?.remove();
    const b = document.createElement('div');
    b.className = `va-bubble va-${who}`;
    b.textContent = text;
    logEl.appendChild(b);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setBusy(on: boolean): void {
    busy = on;
    sendBtn.disabled = on;
    if (micBtn) micBtn.disabled = on;
    sendBtn.textContent = on ? 'רגע...' : 'שליחה';
  }

  function applyResult(r: AssistantResult): void {
    active = r.active;
    addBubble(r.reply, 'bot');
    if (r.choosePlace) addPlaceChoices(r.choosePlace);
    undoBtn.hidden = !canUndo();
    renderSession();
  }

  /** A place it didn't know: the known places it sounds like, as buttons. */
  function addPlaceChoices(c: NonNullable<AssistantResult['choosePlace']>): void {
    const box = document.createElement('div');
    box.className = 'va-choices';
    for (const name of [...c.options, c.said]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm';
      btn.textContent = name === c.said ? `מקום חדש: "${name}"` : name;
      btn.addEventListener('click', () => {
        box.remove();
        addBubble(name, 'user');
        setBusy(true);
        void runCommand(c.command, { placeAsSaid: name })
          .then((r) => { applyResult(r); if (r.opened && micBtn && !isDictating()) setTimeout(() => micBtn.click(), 700); })
          .catch((err: unknown) => addBubble((err as Error).message || 'משהו השתבש.', 'error'))
          .finally(() => setBusy(false));
      });
      box.appendChild(btn);
    }
    logEl.appendChild(box);
    logEl.scrollTop = logEl.scrollHeight;
  }

  async function send(text: string): Promise<void> {
    text = text.trim();
    if (!text || busy) return;
    textEl.value = '';
    addBubble(text, 'user');
    setBusy(true);
    let opened = false;
    try {
      const r = await runCommand(text);
      opened = !!r.opened;
      hapticDone();
      applyResult(r);
    } catch (err) {
      hapticError();
      addBubble((err as Error).message || 'משהו השתבש.', 'error');
    } finally {
      setBusy(false);
    }
    // just opened — listen straight away for what was seen
    if (opened && micBtn && !isDictating()) setTimeout(() => micBtn.click(), 700);
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); void send(textEl.value); });

  micBtn?.addEventListener('click', () => {
    if (isDictating()) { stopDictation(); return; }
    micBtn.classList.add('listening');
    textEl.value = '';
    textEl.placeholder = 'מקשיב...';
    let heard = '';
    startDictation({
      onInterim: (t) => { textEl.value = t; },
      onFinal: (t) => { heard = t; textEl.value = t; },
      onError: (msg) => toast(msg, true, 5000),
      onEnd: () => {
        micBtn.classList.remove('listening');
        textEl.placeholder = 'מדברים או כותבים כאן...';
        if (heard.trim()) void send(heard);
      },
    });
  });

  sessionEl.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('#va-open-obs') && active) { stop(); navigate('detail', { viewId: active.id }); return; }
    if (t.closest('#va-track-btn') && active) {
      const obs = active;
      void (trackRunning ? stopObservationTracking().then(() => true) : startObservationTracking(obs)).then((ok) => {
        if (!ok) toast('אין הרשאת מיקום — אפשר לאשר אותה בהגדרות הטלפון', true, 5000);
        renderSession();
      });
      return;
    }
    if (t.closest('#va-close-obs') && !busy) {
      setBusy(true);
      void closeActiveObservation().then(applyResult).finally(() => setBusy(false));
    }
  });

  undoBtn.addEventListener('click', () => {
    if (busy) return;
    setBusy(true);
    void undoLast().then((r) => {
      active = r.active;
      undoBtn.hidden = true;
      addBubble(r.error ?? 'הפעולה האחרונה בוטלה.', r.error ? 'error' : 'bot');
      renderSession();
    }).finally(() => setBusy(false));
  });

  const timer = window.setInterval(() => { if (document.body.contains(wrap)) renderSession(); else window.clearInterval(timer); }, 30000);

  function stop(): void {
    if (isDictating()) stopDictation();
    window.clearInterval(timer);
    closeModal();
  }
  wrap.querySelector('#va-close')!.addEventListener('click', stop);

  void getActiveObservation().then((a) => { active = a; renderSession(); });
  renderSession();
  if (listen && micBtn) setTimeout(() => micBtn.click(), 400);
}

/** Top-of-screen entry point (home and journal): the active ongoing
 * observation when there is one, otherwise just the button. Clicks are
 * handled by the host view via `[data-voice-assistant]`. */
/* ---------- the open observation's two timers ----------
 * One counts up (how long it's been open), one counts down to when it
 * closes by itself (lib/auto-close.ts), with buttons that add time. Every
 * timer on screen ticks from one shared interval. */
const hms = (ms: number): string => {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

export function obsTimersHtml(o: Observation): string {
  const start = new Date(o.startTime || o.dateTime).getTime();
  const at = closeAtOf(o);
  ensureTimerTicks();
  return `
    <div class="obs-timers" data-obs-id="${o.id}">
      <div class="obs-timer obs-timer-up">
        <span class="obs-timer-label">${icon('clock')} זמן בתצפית</span>
        <b data-count-up="${start}">${hms(Date.now() - start)}</b>
        <span class="obs-timer-sub">מ-${hhmm(start)}</span>
      </div>
      <div class="obs-timer obs-timer-down${at - Date.now() < 10 * 60_000 ? ' soon' : ''}" data-close-box="${at}">
        <span class="obs-timer-label">${icon('clock')} נסגרת בעוד</span>
        <b data-count-down="${at}">${hms(at - Date.now())}</b>
        <span class="obs-timer-sub">ב-${hhmm(at)}</span>
        <span class="obs-timer-add">
          <button type="button" class="btn btn-sm" data-extend-ms="${30 * 60_000}" data-extend-id="${o.id}">+30 דק׳</button>
          <button type="button" class="btn btn-sm" data-extend-ms="${60 * 60_000}" data-extend-id="${o.id}">+שעה</button>
        </span>
      </div>
    </div>`;
}

let ticking = false;
function ensureTimerTicks(): void {
  if (ticking) return;
  ticking = true;
  setInterval(() => {
    const now = Date.now();
    document.querySelectorAll<HTMLElement>('[data-count-up]').forEach((el) => { el.textContent = hms(now - Number(el.dataset.countUp)); });
    document.querySelectorAll<HTMLElement>('[data-count-down]').forEach((el) => { el.textContent = hms(Number(el.dataset.countDown) - now); });
    document.querySelectorAll<HTMLElement>('[data-close-box]').forEach((el) => { el.classList.toggle('soon', Number(el.dataset.closeBox) - now < 10 * 60_000); });
  }, 1000);
  // "+30 דק׳" / "+שעה" wherever the timers are shown
  document.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-extend-ms]');
    if (!btn) return;
    e.stopPropagation();
    btn.disabled = true;
    void extendAutoClose(btn.dataset.extendId, Number(btn.dataset.extendMs)).then((at) => {
      if (at) toast(`התצפית תיסגר ב-${hhmm(at)}`);
    }).finally(() => { btn.disabled = false; });
  }, true);
}

export function voiceAssistantBarHtml(active: Observation | undefined, withButton: boolean): string {
  if (active) {
    const start = active.startTime || active.dateTime;
    const n = entriesOf(active).filter((e) => e.species).length;
    return `
      <button type="button" class="va-banner" data-voice-assistant>
        <span class="va-live-dot" aria-hidden="true"></span>
        <span class="va-banner-text"><strong>תצפית פעילה${active.locationName ? ` · ${escapeHtml(active.locationName)}` : ''}</strong>
          <span>מ-${new Date(start).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })} · ${n} מינים</span></span>
        <span class="va-banner-mic">${geminiIcon()}</span>
      </button>
      ${obsTimersHtml(active)}`;
  }
  return withButton ? `<button type="button" class="btn btn-block va-open-btn" data-voice-assistant>${geminiIcon('va-badge')} עוזר קולי</button>` : '';
}
