/* lib/notifications.ts — local (device-only) notifications: bird migration
 * season reminders and "on this day" reminders for past observations. No
 * server/push infrastructure is involved — notifications are shown via the
 * Notification API (through the service worker when available) and are only
 * checked when the app itself is opened, since that's the only time a PWA
 * can run JS at all without a real push subscription. Preferences are
 * device-local settings (like theme), not synced between devices. */

import { LocalNotifications, type LocalNotificationSchema } from '@capacitor/local-notifications';
import { getSetting, setSetting, listObservations } from '../db/repository';
import { isNativeApp } from './native';
import { entriesOf } from './observation';
import type { Observation } from '../types';

const KEY_ENABLED = 'notifEnabled';
const KEY_MIGRATION = 'notifMigrationEnabled';
const KEY_ON_THIS_DAY = 'notifOnThisDayEnabled';
const KEY_INACTIVITY = 'notifInactivityEnabled';

/** Days since the last observation before a "haven't logged in a while"
 * nudge starts firing (once/day, until a new observation is saved). */
const INACTIVITY_THRESHOLD_DAYS = 7;

export function notificationsSupported(): boolean {
  return isNativeApp() || typeof Notification !== 'undefined';
}

export type NotifPermission = 'default' | 'granted' | 'denied' | 'unsupported';

/** The Android app's permission, read at startup (initNativeNotifications). */
let nativePermission: NotifPermission = 'default';
const fromNative = (s: string): NotifPermission => (s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'default');

export function permissionState(): NotifPermission {
  if (isNativeApp()) return nativePermission;
  if (!notificationsSupported()) return 'unsupported';
  return Notification.permission;
}

export async function requestPermission(): Promise<NotifPermission> {
  if (isNativeApp()) {
    nativePermission = fromNative((await LocalNotifications.requestPermissions()).display);
    return nativePermission;
  }
  if (!notificationsSupported()) return 'unsupported';
  const result = await Notification.requestPermission();
  return result;
}

/** On in the Android app unless turned off; off in a browser until turned on. */
export async function isEnabled(): Promise<boolean> {
  return getSetting<boolean>(KEY_ENABLED, isNativeApp());
}

export async function setEnabled(value: boolean): Promise<void> {
  await setSetting(KEY_ENABLED, value);
  rescheduleNative();
}

export async function isMigrationEnabled(): Promise<boolean> {
  return getSetting<boolean>(KEY_MIGRATION, true);
}

export async function setMigrationEnabled(value: boolean): Promise<void> {
  await setSetting(KEY_MIGRATION, value);
  rescheduleNative();
}

export async function isOnThisDayEnabled(): Promise<boolean> {
  return getSetting<boolean>(KEY_ON_THIS_DAY, true);
}

export async function setOnThisDayEnabled(value: boolean): Promise<void> {
  await setSetting(KEY_ON_THIS_DAY, value);
  rescheduleNative();
}

export async function isInactivityEnabled(): Promise<boolean> {
  return getSetting<boolean>(KEY_INACTIVITY, true);
}

export async function setInactivityEnabled(value: boolean): Promise<void> {
  await setSetting(KEY_INACTIVITY, value);
  rescheduleNative();
}

interface MigrationWindow { key: string; month: number; day: number; title: string; body: string }

/** Fixed calendar reminders for Israel's bird migration seasons — month is
 * 0-indexed to match Date. Peak dates roughly bracket the busiest weeks of
 * each migration; start dates give a heads-up before it ramps up. */
const MIGRATION_WINDOWS: MigrationWindow[] = [
  { key: 'spring-start', month: 1, day: 15, title: 'עונת נדידת האביב מתחילה', body: 'נדידת האביב יוצאת לדרך — זמן טוב לצאת לצפות.' },
  { key: 'spring-peak', month: 2, day: 15, title: 'שיא נדידת האביב', body: 'אנחנו בשיא נדידת האביב בישראל — ימים טובים לצפרות.' },
  { key: 'autumn-start', month: 7, day: 15, title: 'עונת נדידת הסתיו מתחילה', body: 'נדידת הסתיו יוצאת לדרך — זמן טוב לצאת לצפות.' },
  { key: 'autumn-peak', month: 8, day: 15, title: 'שיא נדידת הסתיו', body: 'אנחנו בשיא נדידת הסתיו בישראל — ימים טובים לצפרות.' },
];

async function showNotification(title: string, body: string, tag: string): Promise<void> {
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, { body, tag, icon: '/icons/icon-192.png' });
      return;
    } catch {
      // fall through to page-context notification
    }
  }
  new Notification(title, { body, tag });
}

async function checkMigration(): Promise<void> {
  const now = new Date();
  for (const w of MIGRATION_WINDOWS) {
    if (now.getMonth() !== w.month || now.getDate() !== w.day) continue;
    const flagKey = `notifiedMigration_${w.key}_${now.getFullYear()}`;
    if (await getSetting<boolean>(flagKey, false)) continue;
    await showNotification(w.title, w.body, `migration-${w.key}`);
    await setSetting(flagKey, true);
  }
}

/** Finds the most recent observation (a year or more back) that falls on
 * today's month/day, mirroring the "on this day" card on the home screen. */
function pickOnThisDay(observations: Observation[], now: Date): Observation | null {
  let best: Observation | null = null;
  let bestDate: Date | null = null;
  for (const obs of observations) {
    const d = new Date(obs.dateTime);
    if (d.getMonth() !== now.getMonth() || d.getDate() !== now.getDate()) continue;
    if (d.getFullYear() >= now.getFullYear()) continue;
    if (!bestDate || d > bestDate) { best = obs; bestDate = d; }
  }
  return best;
}

async function checkOnThisDay(observations: Observation[]): Promise<void> {
  const now = new Date();
  const match = pickOnThisDay(observations, now);
  if (!match) return;
  const flagKey = `notifiedOnThisDay_${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  if (await getSetting<boolean>(flagKey, false)) return;
  const years = now.getFullYear() - new Date(match.dateTime).getFullYear();
  const yearsLabel = years === 1 ? 'לפני שנה' : `לפני ${years} שנים`;
  const place = match.locationName ? ` ב${match.locationName}` : '';
  await showNotification('תצפית מהעבר', `בדיוק ${yearsLabel} צפית${place}. הצצה לתצפית הישנה?`, 'on-this-day');
  await setSetting(flagKey, true);
}

/** A gentle nudge once the most recent observation is more than
 * INACTIVITY_THRESHOLD_DAYS old — skipped entirely for a brand-new user
 * with no observations yet, so it never fires before their first outing. */
async function checkInactivity(observations: Observation[]): Promise<void> {
  if (!observations.length) return;
  const now = new Date();
  const latest = observations.reduce((a, b) => (new Date(a.dateTime) > new Date(b.dateTime) ? a : b));
  const days = Math.floor((now.getTime() - new Date(latest.dateTime).getTime()) / 86_400_000);
  if (days < INACTIVITY_THRESHOLD_DAYS) return;
  const flagKey = `notifiedInactivity_${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  if (await getSetting<boolean>(flagKey, false)) return;
  await showNotification('כבר זמן לצאת לצפות', `לא תיעדת תצפית כבר ${days} ימים — מתי היציאה הבאה?`, 'inactivity');
  await setSetting(flagKey, true);
}

/** Call once at app startup (after Notification permission has been granted
 * and the feature turned on) to check all reminder types for "today". */
export async function checkAndNotify(observations: Observation[]): Promise<void> {
  if (isNativeApp()) { await scheduleNativeReminders(observations); return; }
  if (!notificationsSupported() || Notification.permission !== 'granted') return;
  if (!(await isEnabled())) return;
  if (await isMigrationEnabled()) await checkMigration();
  if (await isOnThisDayEnabled()) await checkOnThisDay(observations);
  if (await isInactivityEnabled()) await checkInactivity(observations);
}

/* ---------- the Android app ----------
 * There the reminders don't wait for the app to be opened: each start (and
 * each settings change) schedules the coming ones with the phone itself —
 * "on this day" for the next 60 days, the migration seasons, and the
 * long-break nudge — replacing whatever was scheduled before. */

const REMINDER_IDS = { onThisDay: 2000, migration: 2100, inactivity: 2200, end: 2300 };
const ON_THIS_DAY_AHEAD_DAYS = 60;
const REMINDER_CHANNEL = 'reminders-popup';

function at(day: Date, hour: number, minute: number): Date {
  const d = new Date(day);
  d.setHours(hour, minute, 0, 0);
  return d;
}

function reminder(id: number, title: string, body: string, when: Date, url: string): LocalNotificationSchema {
  return { id, title, body, schedule: { at: when, allowWhileIdle: true }, channelId: REMINDER_CHANNEL, smallIcon: 'ic_stat_birds', extra: { url } };
}

/** Reads the permission and creates the notification channels. Call once at startup. */
export async function initNativeNotifications(): Promise<void> {
  if (!isNativeApp()) return;
  await LocalNotifications.createChannel({ id: 'active-obs', name: 'תצפית פעילה', description: 'ההתראה הקבועה בזמן שתצפית פתוחה', importance: 2, visibility: 1 });
  // High importance: the reminder pops up as a banner at the top of the
  // screen, not only into the notification shade. (A channel's importance
  // can't be raised once created, hence a new id for the earlier 'reminders'.)
  await LocalNotifications.deleteChannel({ id: 'reminders' }).catch(() => undefined);
  await LocalNotifications.createChannel({ id: REMINDER_CHANNEL, name: 'תזכורות', description: 'היום הזה בשנים קודמות, עונות נדידה והפסקה ארוכה', importance: 4, visibility: 1, vibration: true });
  let display = (await LocalNotifications.checkPermissions()).display;
  if (display === 'prompt' || display === 'prompt-with-rationale') display = (await LocalNotifications.requestPermissions()).display;
  nativePermission = fromNative(display);
}

function rescheduleNative(): void {
  if (!isNativeApp()) return;
  void listObservations().then(scheduleNativeReminders).catch(() => undefined);
}

async function scheduleNativeReminders(observations: Observation[]): Promise<void> {
  if (nativePermission !== 'granted') return;
  const pending = (await LocalNotifications.getPending()).notifications.filter((n) => n.id >= REMINDER_IDS.onThisDay && n.id < REMINDER_IDS.end);
  if (pending.length) await LocalNotifications.cancel({ notifications: pending.map((n) => ({ id: n.id })) });
  if (!(await isEnabled())) return;
  const now = new Date();
  const list: LocalNotificationSchema[] = [];

  if (await isOnThisDayEnabled()) {
    for (let i = 0; i < ON_THIS_DAY_AHEAD_DAYS; i++) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      const when = at(day, 8, 30);
      if (when <= now) continue;
      const match = pickOnThisDay(observations, day);
      if (!match) continue;
      const years = day.getFullYear() - new Date(match.dateTime).getFullYear();
      const yearsLabel = years === 1 ? 'לפני שנה' : `לפני ${years} שנים`;
      const place = match.locationName ? ` ב${match.locationName}` : '';
      const birds = [...new Set(entriesOf(match).map((e) => e.species).filter(Boolean))];
      const seen = birds.length ? ` וראית ${birds.slice(0, 3).join(', ')}${birds.length > 3 ? ` ועוד ${birds.length - 3}` : ''}` : '';
      list.push(reminder(REMINDER_IDS.onThisDay + i, `היום הזה ${yearsLabel}`, `בדיוק ${yearsLabel} צפית${place}${seen}.`, when, `birds://observation?id=${encodeURIComponent(match.id)}`));
    }
  }

  if (await isMigrationEnabled()) {
    MIGRATION_WINDOWS.forEach((w, i) => {
      let when = at(new Date(now.getFullYear(), w.month, w.day), 9, 0);
      if (when <= now) when = at(new Date(now.getFullYear() + 1, w.month, w.day), 9, 0);
      list.push(reminder(REMINDER_IDS.migration + i, w.title, w.body, when, 'birds://home'));
    });
  }

  if ((await isInactivityEnabled()) && observations.length) {
    const latest = observations.reduce((a, b) => (new Date(a.dateTime) > new Date(b.dateTime) ? a : b));
    const due = new Date(latest.dateTime);
    due.setDate(due.getDate() + INACTIVITY_THRESHOLD_DAYS);
    let when = at(due, 18, 0);
    if (when <= now) when = at(now, 18, 0);
    if (when <= now) when = at(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), 18, 0);
    const days = Math.max(INACTIVITY_THRESHOLD_DAYS, Math.floor((when.getTime() - new Date(latest.dateTime).getTime()) / 86_400_000));
    list.push(reminder(REMINDER_IDS.inactivity, 'כבר זמן לצאת לצפות', `לא תיעדת תצפית כבר ${days} ימים — מתי היציאה הבאה?`, when, 'birds://new'));
  }

  if (list.length) await LocalNotifications.schedule({ notifications: list });
}
