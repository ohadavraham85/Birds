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

import { SpeechRecognition as NativeSpeech } from '@capacitor-community/speech-recognition';
import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from './native';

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
const VoicePopup = registerPlugin<{ listen(o: { language: string; prompt?: string }): Promise<{ text: string; canceled?: boolean }> }>('VoicePopup');

async function listenOnce(): Promise<string> {
  const r = await NativeSpeech.start({ language: 'he-IL', maxResults: 1, partialResults: false, popup: false });
  return (r.matches?.[0] || '').trim();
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
      let heardSomething = false;
      do {
        handlers.onInterim('');
        let text = '';
        try {
          text = await listenOnce();
        } catch (err) {
          const msg = (err as Error).message || '';
          // Silence in the middle of a continuous dictation just ends it.
          if (continuous && heardSomething && /No match|No speech input|understand/.test(msg)) break;
          throw err;
        }
        if (text) { heardSomething = true; handlers.onFinal(text); }
      } while (continuous && !session.stopped);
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
  if (isNativeApp()) { void startNative(handlers, options.continuous ?? false, options.prompt); return; }
  const Ctor = getCtor();
  if (!Ctor) { handlers.onError('דפדפן זה אינו תומך בהכתבה קולית'); return; }

  const rec = new Ctor();
  rec.lang = 'he-IL';
  rec.continuous = options.continuous ?? false;
  rec.interimResults = true;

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
      if (r.isFinal) finalText += r[0].transcript;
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
