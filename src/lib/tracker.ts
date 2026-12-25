/* lib/tracker.ts — the Android app's background GPS recorder
 * (android/…/tracker/TrackerService.java): keeps recording with the screen
 * off, and saves battery by the phone's motion sensor while you stand still.
 * Used for an open (ongoing) observation (lib/active-tracking.ts) and for a
 * new observation's form (lib/gps-track.ts). Nothing here runs in a browser. */

import { registerPlugin, type PermissionState } from '@capacitor/core';
import type { TrackPoint } from '../types';

export interface TrackerState {
  running: boolean;
  /** Which recording this is: an observation id, or FORM_TRACK_ID. */
  obsId: string;
  startedAt: number;
  endedAt: number;
  distance: number;
  count: number;
  points?: TrackPoint[];
  /** Points in the file (with `points`). */
  total?: number;
}

interface Perms { location: PermissionState; notifications: PermissionState }

const BirdsTracker = registerPlugin<{
  start(o: { obsId: string; title: string; detail: string }): Promise<void>;
  update(o: { title?: string; detail?: string }): Promise<void>;
  stop(): Promise<TrackerState>;
  status(): Promise<TrackerState>;
  points(o: { from: number }): Promise<TrackerState>;
  clear(): Promise<void>;
  diagnostics(): Promise<TrackerDiagnostics>;
  openSettings(o: { what: PhoneSettingsPage }): Promise<void>;
  showActive(o: { obsId: string; title: string; text: string; chip: string; since: number }): Promise<void>;
  /** Every open observation in its own notification (app version 8+). */
  showActiveList(o: { items: { obsId: string; title: string; text: string; chip: string; since: number }[] }): Promise<void>;
  hideActive(): Promise<void>;
  checkPermissions(): Promise<Perms>;
  requestPermissions(o?: { permissions: ('location' | 'notifications')[] }): Promise<Perms>;
}>('BirdsTracker');

export interface TrackerDiagnostics {
  sdk: number;
  manufacturer: string;
  notificationsEnabled: boolean;
  location: boolean;
  batteryUnrestricted: boolean;
  exactAlarms: boolean;
  /** Notification channel id → importance (0 = turned off by the user). */
  channels: Record<string, number>;
  /** Android 16+: Live Updates (the chip at the top of the screen) allowed. */
  promotedAllowed: boolean;
  /** Ids of the app's notifications shown right now. */
  shown: number[];
  /** Why the recorder last failed to start, if it did. */
  lastError: string;
  tracker: TrackerState;
}

export type PhoneSettingsPage = 'notifications' | 'battery' | 'alarms' | 'promoted' | 'app';

/** The open observation's notification while no route is recorded. */
export const showActiveNotification = (o: { obsId: string; title: string; text: string; chip: string; since: number }): Promise<void> => BirdsTracker.showActive(o);
export const showActiveNotifications = (items: { obsId: string; title: string; text: string; chip: string; since: number }[]): Promise<void> => BirdsTracker.showActiveList({ items });
export const hideActiveNotification = (): Promise<void> => BirdsTracker.hideActive();
/** Notification ids: the open observation, and the route recording. */
export const ACTIVE_NOTIFICATION_ID = 1001;
export const TRACKING_NOTIFICATION_ID = 4242;

export const trackerDiagnostics = (): Promise<TrackerDiagnostics> => BirdsTracker.diagnostics();
export const openPhoneSettings = (what: PhoneSettingsPage): Promise<void> => BirdsTracker.openSettings({ what });

/** The recording of a new observation's form, before it has an id. */
export const FORM_TRACK_ID = '__form__';

/** Asks for location (and, for the recording's notification, notifications). */
export async function ensureTrackerPermission(): Promise<boolean> {
  let p = await BirdsTracker.checkPermissions();
  if (p.location !== 'granted') p = await BirdsTracker.requestPermissions({ permissions: ['location', 'notifications'] });
  return p.location === 'granted';
}

/** false when location permission was refused. */
export async function startTracker(obsId: string, title: string, detail: string): Promise<boolean> {
  if (!(await ensureTrackerPermission())) return false;
  await BirdsTracker.start({ obsId, title, detail });
  return true;
}

export const updateTracker = (title: string, detail: string): Promise<void> => BirdsTracker.update({ title, detail });
export const stopTracker = (): Promise<TrackerState> => BirdsTracker.stop();
export const trackerStatus = (): Promise<TrackerState> => BirdsTracker.status();
export const trackerPoints = (from: number): Promise<TrackerState> => BirdsTracker.points({ from });
export const clearTracker = (): Promise<void> => BirdsTracker.clear();
