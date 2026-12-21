/* lib/haptics.ts — vibration feedback. In the Android app it goes through
 * the native Haptics plugin (the WebView's own navigator.vibrate does
 * nothing there); in a browser it uses the Vibration API where it exists
 * (iOS Safari has none — a no-op). Taps app-wide get it from the delegated
 * listeners in setupHaptics(); the voice recording calls the named patterns. */

import { Haptics } from '@capacitor/haptics';
import { isNativeApp } from './native';

export function haptic(ms = 12): void {
  if (isNativeApp()) { void Haptics.vibrate({ duration: ms }).catch(() => undefined); return; }
  try { navigator.vibrate?.(ms); } catch { /* unsupported — no-op */ }
}

function pattern(steps: number[]): void {
  if (!isNativeApp()) { try { navigator.vibrate?.(steps); } catch { /* no-op */ } return; }
  // vibrate, pause, vibrate… (even entries vibrate)
  let at = 0;
  steps.forEach((ms, i) => {
    if (i % 2 === 0) setTimeout(() => { void Haptics.vibrate({ duration: ms }).catch(() => undefined); }, at);
    at += ms;
  });
}

/** Feedback of the voice recording and the assistant. */
export const hapticRecordStart = (): void => haptic(40);
export const hapticRecordEnd = (): void => pattern([25, 70, 25]);
export const hapticDone = (): void => haptic(30);
export const hapticError = (): void => pattern([90, 80, 90]);

/** A short pulse on taps, toggles and typing, app-wide. */
export function setupHaptics(): void {
  document.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button, .btn, [role="button"], .tab, .tag-badge, .combo-list button')) haptic();
  }, true);
  document.addEventListener('change', (e) => {
    const t = e.target as HTMLElement;
    if (t.matches('input[type="checkbox"], input[type="radio"], input[type="range"], select')) haptic();
  }, true);
  let lastTypingHaptic = 0;
  document.addEventListener('input', (e) => {
    const t = e.target as HTMLElement;
    if (!t.matches('input[type="text"], input[type="number"], input[type="search"], input[type="url"], input[type="datetime-local"], textarea')) return;
    const now = Date.now();
    if (now - lastTypingHaptic < 150) return;
    lastTypingHaptic = now;
    haptic(6);
  }, true);
}
