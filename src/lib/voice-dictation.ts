/* lib/voice-dictation.ts — wraps the browser's Web Speech API (SpeechRecognition)
 * so a whole observation can be dictated by voice instead of typed.
 *
 * Browser support varies: works well in Chrome/Android (which is what most
 * phones running this PWA in the field will be), but is unsupported in
 * Firefox and historically flaky in Safari/iOS. It also isn't offline —
 * Chrome's implementation streams the audio to a cloud speech service, so
 * dictation needs a live network connection even though the rest of the app
 * works fully offline. Both limitations are surfaced to the user rather than
 * silently failing.
 *
 * In the Android app (Capacitor) the WebView has no Web Speech API, so the
 * phone's own speech recognizer is used instead, through the
 * @capacitor-community/speech-recognition plugin — same handlers either way. */

import { hapticRecordStart, hapticRecordEnd, hapticError } from './haptics';
import { SpeechRecognition as NativeSpeech } from '@capacitor-community/speech-recognition';
import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from './native';
import { listRegionSpecies } from './regions';
import { listLocationRows } from '../db/repository';

/** Every recording is exactly this long — a red bar counts it down. */
export const RECORD_MS = 4000;

/* ---------- picking the best of the recognizer's guesses ----------
 * The recognizer offers several guesses for what was said. The one that
 * names the most known species and places (the active species list and the
 * saved places) wins — "שלדג" over "שלד ג", "עמק החולה" over "עמק הכולה". */
let vocabulary: string[] = [];
async function loadVocabulary(): Promise<void> {
  try {
    const [species, places] = await Promise.all([listRegionSpecies(), listLocationRows()]);
    vocabulary = [...species, ...places.map((p) => p.name)].filter((w) => w.length > 1);
  } catch { /* keep the last list */ }
}
const norm = (s: string): string => s.toLowerCase().replace(/[\u0591-\u05C7]/g, '').replace(/[-־"'״׳]/g, ' ').replace(/\s+/g, ' ').trim();
function score(text: string): number {
  const t = ` ${norm(text)} `;
  let n = 0;
  for (const w of vocabulary) {
    const v = norm(w);
    if (v && t.includes(` ${v} `)) n += 2 + v.split(' ').length; // whole names, longer names count more
    else if (v.length > 3 && t.includes(v)) n += 1;
  }
  return n;
}
/** The guess that names the most known species and places (ties: the recognizer's own first choice). */
export function bestGuess(guesses: string[]): string {
  const list = guesses.map((g) => g.trim()).filter(Boolean);
  if (list.length <= 1 || !vocabulary.length) return list[0] ?? '';
  let best = list[0]!, top = score(best);
  for (const g of list.slice(1)) { const s = score(g); if (s > top) { best = g; top = s; } }
  return best;
}

/* ---------- the red countdown bar ---------- */
let barEl: HTMLElement | null = null;
let barTimer: ReturnType<typeof setTimeout> | null = null;
function showRecordBar(): void {
  hideRecordBar();
  const el = document.createElement('div');
  el.className = 'rec-bar';
  el.setAttribute('role', 'status');
  el.innerHTML = `<div class="rec-bar-track"><div class="rec-bar-fill"></div></div><span class="rec-bar-label">מקליט · <b>${RECORD_MS / 1000}</b> שניות</span>`;
  document.body.appendChild(el);
  const fill = el.querySelector<HTMLElement>('.rec-bar-fill')!;
  const secs = el.querySelector<HTMLElement>('.rec-bar-label b')!;
  const t0 = performance.now();
  // the bar empties over the recording; the seconds count down
  const tick = (): void => {
    if (barEl !== el) return;
    const left = Math.max(0, RECORD_MS - (performance.now() - t0));
    secs.textContent = (left / 1000).toFixed(1);
    fill.style.transform = `scaleX(${left / RECORD_MS})`;
    if (left > 0) requestAnimationFrame(tick);
  };
  barEl = el;
  requestAnimationFrame(tick);
  barTimer = setTimeout(() => stopDictation(), RECORD_MS);
}
function hideRecordBar(): void {
  if (barTimer) { clearTimeout(barTimer); barTimer = null; }
  barEl?.remove();
  barEl = null;
}

interface SpeechRecognitionResultLike {
  0: { transcript: string };
  isFinal: boolean;
}
interface SpeechRecognitionEventLike extends Event {
  results: ArrayLike<SpeechRecognitionResultLike>;
  resultIndex: number;
}
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isVoiceDictationSupported(): boolean {
  return isNativeApp() || getCtor() != null;
}

let active: SpeechRecognitionLike | null = null;
/** The Android app's recognizer session, while one runs. */
let nativeSession: { stopped: boolean } | null = null;

const NATIVE_ERRORS: Record<string, string> = {
  'No match': 'לא זוהה דיבור — נסו שוב',
  'No speech input': 'לא זוהה דיבור — נסו שוב',
  "Didn't understand, please try again.": 'לא זוהה דיבור — נסו שוב',
  'Insufficient permissions': 'אין הרשאה למיקרופון — יש לאשר אותה בהגדרות הטלפון',
  'Missing permission': 'אין הרשאה למיקרופון — יש לאשר אותה בהגדרות הטלפון',
  'Network error': 'נדרש חיבור רשת פעיל להכתבה קולית',
  'Network timeout': 'נדרש חיבור רשת פעיל להכתבה קולית',
  'Speech recognition service is not available.': 'אין בטלפון שירות זיהוי דיבור (Google) — אפשר להתקין את אפליקציית Google',
};

/** In the app, dictation listens in place (no window over the screen), as it
 * did at first — the birder keeps seeing the form while speaking. Only when
 * the phone's in-app recognizer itself fails (some phones' speech services
 * do) does it fall back to the phone's own voice window (Google's "speak now"). */
let inAppBroken = false;

/** android/…/VoicePopupPlugin.java */
export const VoicePopup = registerPlugin<{
  listen(o: { language: string; prompt?: string }): Promise<{ text: string; canceled?: boolean }>;
  /** The floating voice window (VoiceFloatActivity) — see lib/voice-float.ts. */
  floatInfo(): Promise<{ floating: boolean }>;
  floatResize(o: { height: number }): Promise<void>;
  floatMove(o: { dx: number; dy: number }): Promise<void>;
  floatClose(): Promise<void>;
  floatOpenApp(o: { link: string }): Promise<void>;
}>('VoicePopup');

async function listenOnce(): Promise<string> {
  // several guesses — the best one is picked by the known names in it
  const r = await NativeSpeech.start({ language: 'he-IL', maxResults: 5, partialResults: false, popup: false });
  return bestGuess(r.matches ?? []);
}

/** Errors that are about the moment (silence, no permission, no network) — not a broken recognizer. */
const USER_ERRORS = /No match|No speech input|understand|permission|Network/i;

async function startNative(handlers: DictationHandlers, continuous: boolean, prompt?: string): Promise<void> {
  const session = { stopped: false };
  nativeSession = session;
  const end = (): void => { if (nativeSession === session) nativeSession = null; handlers.onEnd(); };
  if (!inAppBroken) {
    try {
      let perm = await NativeSpeech.checkPermissions();
      if (perm.speechRecognition !== 'granted') perm = await NativeSpeech.requestPermissions();
      if (perm.speechRecognition !== 'granted') throw new Error('Missing permission');
      // The recognizer stops by itself at a pause — keep listening until
      // the 4 seconds are up, so a pause mid-sentence doesn't cut it short.
      let heardSomething = false;
      while (!session.stopped) {
        handlers.onInterim('');
        let text = '';
        try {
          text = await listenOnce();
        } catch (err) {
          const msg = (err as Error).message || '';
          if (session.stopped) break;
          if (/No match|No speech input|understand/.test(msg)) { await new Promise((r) => setTimeout(r, 120)); continue; }
          throw err;
        }
        if (text) { heardSomething = true; handlers.onFinal(text); }
      }
      if (!heardSomething) handlers.onError('לא זוהה דיבור — נסו שוב');
      end();
      return;
    } catch (err) {
      const msg = (err as Error).message || '';
      if (session.stopped) { end(); return; }
      if (USER_ERRORS.test(msg)) { handlers.onError(NATIVE_ERRORS[msg] || `שגיאת הכתבה: ${msg}`); end(); return; }
      // the in-app recognizer doesn't work on this phone — the voice window from now on
      inAppBroken = true;
    }
  }
  try {
    do {
      handlers.onInterim('');
      const r = await VoicePopup.listen({ language: 'he-IL', prompt: prompt ?? (continuous ? 'דברו עכשיו · סגירת החלון מסיימת' : 'דברו עכשיו') });
      const text = r.text.trim();
      if (!text) break;
      handlers.onFinal(text);
    } while (continuous && !session.stopped);
  } catch (err) {
    const msg = (err as Error).message || '';
    if (!session.stopped) handlers.onError(NATIVE_ERRORS[msg] || `שגיאת הכתבה: ${msg}`);
  }
  end();
}

export interface DictationHandlers {
  /** Fired repeatedly while speaking, with the best-guess transcript so far. */
  onInterim: (text: string) => void;
  /** Fired once when the recognizer settles on a final transcript. */
  onFinal: (text: string) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}

/** Starts listening; safely no-ops if already listening or if the browser
 * doesn't support the API (call isVoiceDictationSupported() first to decide
 * whether to show the mic button's active state at all).
 *
 * `continuous: true` keeps the recognizer listening across pauses between
 * sentences instead of stopping after the first one — used by the home
 * screen's whole-observation dictation, where the birder describes several
 * species/location/notes in one go rather than a single short phrase. */
export function startDictation(handlers: DictationHandlers, options: { continuous?: boolean; prompt?: string } = {}): void {
  if (active || nativeSession) return;
  void loadVocabulary();
  // every recording runs exactly RECORD_MS, shown by the red bar, then stops by itself
  showRecordBar();
  hapticRecordStart(); // a buzz when recording starts…
  const done = handlers.onEnd;
  const final = handlers.onFinal;
  const fail = handlers.onError;
  const continuous = options.continuous ?? false;
  // a single-phrase caller gets everything said in the 4 seconds as one phrase
  const parts: string[] = [];
  handlers = {
    ...handlers,
    onFinal: (t) => { if (continuous) final(t); else parts.push(t); },
    onEnd: () => { hideRecordBar(); hapticRecordEnd(); if (!continuous && parts.length) final(parts.join(' ')); done(); }, // …and a double one when it stops
    onError: (msg) => { hapticError(); fail(msg); },
  };
  if (isNativeApp()) { void startNative(handlers, options.continuous ?? false, options.prompt); return; }
  const Ctor = getCtor();
  if (!Ctor) { handlers.onError('דפדפן זה אינו תומך בהכתבה קולית'); handlers.onEnd(); return; }

  const rec = new Ctor();
  rec.lang = 'he-IL';
  rec.continuous = true; // the 4-second bar ends it, not a pause
  rec.interimResults = true;
  (rec as unknown as { maxAlternatives: number }).maxAlternatives = 5;

  // Some Chrome/Android builds re-fire the exact same finalized segment a
  // second time (same text, same isFinal) instead of moving on to the next
  // one — with `continuous: true` this silently double-applies whatever the
  // caller does per onFinal call (e.g. the observation form adding a species
  // row twice for what was really one spoken phrase). Guards only against a
  // literal repeat of the last final text, so two genuinely different
  // phrases in one recording still each fire their own onFinal as before.
  let lastFinalText = '';
  rec.onresult = (e) => {
    let finalText = '';
    let interimText = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i]!;
      if (r.isFinal) {
        const alts = Array.from({ length: (r as unknown as { length: number }).length || 1 }, (_, k) => (r as unknown as Record<number, { transcript: string }>)[k]?.transcript ?? '');
        finalText += bestGuess(alts) || r[0].transcript;
      }
      else interimText += r[0].transcript;
    }
    const trimmedFinal = finalText.trim();
    if (trimmedFinal) {
      if (trimmedFinal !== lastFinalText) { lastFinalText = trimmedFinal; handlers.onFinal(trimmedFinal); }
    } else if (interimText) handlers.onInterim(interimText.trim());
  };
  rec.onerror = (e) => {
    const messages: Record<string, string> = {
      'not-allowed': 'הגישה למיקרופון נחסמה — יש לאשר הרשאה בדפדפן',
      'no-speech': 'לא זוהה דיבור — נסו שוב',
      network: 'נדרש חיבור רשת פעיל להכתבה קולית',
    };
    handlers.onError(messages[e.error] || `שגיאת הכתבה: ${e.error}`);
  };
  rec.onend = () => { active = null; handlers.onEnd(); };

  active = rec;
  rec.start();
}

export function stopDictation(): void {
  active?.stop();
  if (nativeSession) {
    nativeSession.stopped = true;
    // The plugin's stop() never resolves — don't wait on it. The phrase heard
    // so far still arrives through the pending start().
    void NativeSpeech.stop().catch(() => undefined);
  }
}

export function isDictating(): boolean {
  return active != null || nativeSession != null;
}
