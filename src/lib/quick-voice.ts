/* lib/quick-voice.ts — the voice-assistant widget's one tap: the phone's
 * voice window opens right away (no chat window, no second mic button).
 * With no open observation you say where you are and it opens (route,
 * notification and all, as usual); with one open you say what you saw and
 * it's added. Opening and adding are understood by the app itself
 * (lib/voice-assistant.ts) — instant and offline; only other things go to
 * Gemini. The result shows in a small window with "עוד" to keep going. */

import { showModal, toast } from './ui';
import { escapeHtml } from './markdown';
import { icon, geminiIcon } from './icons';
import { startDictation, isDictating } from './voice-dictation';
import { runCommand, getActiveObservation } from './voice-assistant';
import { listRegionSpecies } from './regions';
import { parseObservationVoice } from './voice-parse';
import { navigate } from '../main';

/** One sentence from the voice window ('' if closed without speaking). */
function listenOnce(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    let heard = '';
    startDictation({
      onInterim: () => undefined,
      onFinal: (t) => { heard = t; },
      onError: (msg) => toast(msg, true, 5000),
      onEnd: () => resolve(heard.trim()),
    }, { prompt });
  });
}

const OPEN_WORDS = /(?:תפתח|פתח|לפתוח|פותח|תתחיל|התחל|להתחיל|מתחיל)\s/;

export async function quickVoice(): Promise<void> {
  if (isDictating()) return;
  const active = await getActiveObservation();
  const said = await listenOnce(active
    ? `${active.locationName || 'תצפית פעילה'} · מה ראיתם? (למשל: 2 נשרים)`
    : 'איפה התצפית? אמרו את שם המקום');
  if (!said) return;

  let command = said;
  if (!active && !OPEN_WORDS.test(` ${said} `)) {
    // no open observation: what was said is the place — unless it was birds,
    // then open one right here (by GPS) and add them
    const birds = parseObservationVoice(said, await listRegionSpecies(), []).species;
    command = birds ? 'תפתח תצפית' : `תפתח תצפית ב${said}`;
    if (birds) {
      await runCommand(command);
      command = said;
    }
  }
  let reply: string;
  let error = false;
  try {
    reply = (await runCommand(command)).reply;
  } catch (err) {
    reply = (err as Error).message || 'משהו השתבש.';
    error = true;
  }
  showResult(said, reply, error);
}

function showResult(said: string, reply: string, error: boolean): void {
  const box = document.createElement('div');
  box.className = 'va';
  box.innerHTML = `
    <h3>${geminiIcon()} עוזר קולי</h3>
    <div class="va-bubble va-user">${escapeHtml(said)}</div>
    <div class="va-bubble ${error ? 'va-error' : 'va-bot'}">${escapeHtml(reply)}</div>
    <div class="modal-actions">
      <button type="button" class="btn btn-primary" id="qv-more">${icon('mic')} עוד</button>
      <button type="button" class="btn" id="qv-open">${icon('journal')} לתצפית</button>
      <button type="button" class="btn" id="qv-close">סגירה</button>
    </div>`;
  const close = showModal(box);
  box.querySelector('#qv-close')!.addEventListener('click', close);
  box.querySelector('#qv-more')!.addEventListener('click', () => { close(); void quickVoice(); });
  box.querySelector('#qv-open')!.addEventListener('click', () => {
    void getActiveObservation().then((a) => { close(); if (a) navigate('detail', { viewId: a.id }); else navigate('cards'); });
  });
}
