/* lib/auto-close.ts — an open (ongoing) observation closes by itself 3 hours
 * after it was opened, so one forgotten in the field doesn't run for days.
 *
 *  - 10 minutes before, a notification pops up: "התצפית ב… תיסגר ב-HH:MM",
 *    with "השאר פתוחה עוד שעה" and "סגירה עכשיו".
 *  - The closing time shows in the open-observation notification and on the
 *    home screen (with a countdown once it's near).
 *  - At the time it's closed, with its end time set to that moment — right
 *    then if the app is open, otherwise as soon as it's opened again (a
 *    notification at that time tells it closed). A route recorded past it is
 *    cut at the closing time (lib/active-tracking.ts).
 * "השאר פתוחה" pushes the time an hour on (Observation.autoCloseAt). */

import { LocalNotifications } from '@capacitor/local-notifications';
import { isNativeApp } from './native';
import { listObservations, saveObservation, getObservation } from '../db/repository';
import type { Observation } from '../types';

export const AUTO_CLOSE_MS = 3 * 60 * 60 * 1000;
const WARN_BEFORE_MS = 10 * 60 * 1000;
const EXTEND_MS = 60 * 60 * 1000;
/** Local-notification ids (the reminders use 2000–2299). */
const IDS = { warn: 9101, closed: 9102 } as const;
const CHANNEL = 'reminders-popup';
const ACTIONS = 'obs-autoclose';

/** When this open observation closes by itself. */
export function closeAtOf(o: Pick<Observation, 'autoCloseAt' | 'startTime' | 'dateTime'>): number {
  if (o.autoCloseAt) return new Date(o.autoCloseAt).getTime();
  return new Date(o.startTime || o.dateTime).getTime() + AUTO_CLOSE_MS;
}

export const hhmm = (ms: number): string => new Date(ms).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });

async function activeObservation(): Promise<Observation | null> {
  const all = await listObservations();
  return all.filter((o) => o.status === 'active').sort((a, b) => ((a.startTime || a.dateTime) < (b.startTime || b.dateTime) ? 1 : -1))[0] ?? null;
}

/** Closes it with the end time at its closing time (not "now", if the app was opened later). */
async function closeAt(o: Observation, end: number): Promise<void> {
  const endIso = new Date(end).toISOString();
  const start = new Date(o.startTime || o.dateTime).getTime();
  await saveObservation({ ...o, status: 'completed', endTime: endIso, durationMinutes: Math.max(0, Math.round((end - start) / 60_000)) });
}

let timer: ReturnType<typeof setTimeout> | undefined;
let scheduledFor = '';

/** Brings everything in line: closes an observation whose time has come,
 * keeps the in-app timer and the two scheduled notifications right. Cheap — call it often. */
export async function syncAutoClose(onClosed?: (o: Observation) => void): Promise<void> {
  // every open observation whose time has come closes — not just the newest
  const now = Date.now();
  for (const old of (await listObservations()).filter((x) => x.status === 'active' && !x.deleted)) {
    const due = closeAtOf(old);
    if (now >= due) { await closeAt(old, due); onClosed?.(old); }
  }
  const o = await activeObservation();
  clearTimeout(timer);
  if (!o) { await cancelNotifications(); scheduledFor = ''; return; }
  const at = closeAtOf(o);
  if (Date.now() >= at) {
    await closeAt(o, at);
    await cancelNotifications();
    scheduledFor = '';
    onClosed?.(o);
    return;
  }
  // in the app: close right on time (setTimeout can't wait longer than ~24 days; 3 hours is fine)
  timer = setTimeout(() => { void syncAutoClose(onClosed); }, Math.min(at - Date.now() + 500, 2 ** 31 - 1));
  const key = `${o.id}@${at}`;
  if (key !== scheduledFor) { scheduledFor = key; await scheduleNotifications(o, at); }
}

/** "השאר פתוחה עוד שעה" (or any amount) — added to whichever is later, now or the planned time. */
export async function extendAutoClose(id?: string, ms = EXTEND_MS): Promise<number | null> {
  const o = id ? await getObservation(id) : await activeObservation();
  if (!o || o.status !== 'active') return null;
  const next = Math.max(Date.now(), closeAtOf(o)) + ms;
  await saveObservation({ ...o, autoCloseAt: new Date(next).toISOString() });
  return next;
}

/* ---------- the two notifications (Android app) ---------- */

let actionsRegistered = false;

async function cancelNotifications(): Promise<void> {
  if (!isNativeApp()) return;
  await LocalNotifications.cancel({ notifications: [{ id: IDS.warn }, { id: IDS.closed }] }).catch(() => undefined);
}

async function scheduleNotifications(o: Observation, at: number): Promise<void> {
  if (!isNativeApp()) return;
  try {
    if (!actionsRegistered) {
      await LocalNotifications.registerActionTypes({ types: [{ id: ACTIONS, actions: [
        { id: 'keep', title: 'השאר פתוחה עוד שעה' },
        { id: 'close', title: 'סגירה עכשיו', foreground: true },
      ] }] });
      actionsRegistered = true;
    }
    await cancelNotifications();
    const place = o.locationName ? ` ב${o.locationName}` : '';
    const url = `birds://observation?id=${encodeURIComponent(o.id)}`;
    const list = [];
    const warnAt = at - WARN_BEFORE_MS;
    if (warnAt > Date.now() + 5000) {
      list.push({
        id: IDS.warn, title: `התצפית${place} תיסגר בעוד 10 דקות`,
        body: `היא פתוחה כבר כמעט 3 שעות ותיסגר לבד ב-${hhmm(at)}. אפשר להשאיר אותה פתוחה עוד שעה.`,
        schedule: { at: new Date(warnAt), allowWhileIdle: true }, channelId: CHANNEL, smallIcon: 'ic_stat_birds',
        actionTypeId: ACTIONS, extra: { url, obsId: o.id, kind: 'autoclose-warn' },
      });
    }
    list.push({
      id: IDS.closed, title: `התצפית${place} נסגרה`,
      body: `נסגרה לבד ב-${hhmm(at)}, אחרי שהייתה פתוחה. לחצו כדי לראות אותה.`,
      schedule: { at: new Date(at), allowWhileIdle: true }, channelId: CHANNEL, smallIcon: 'ic_stat_birds',
      extra: { url, obsId: o.id, kind: 'autoclose-closed' },
    });
    await LocalNotifications.schedule({ notifications: list });
  } catch { /* notifications are best-effort; the closing itself still happens in the app */ }
}
