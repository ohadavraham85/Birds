/* lib/active-tracking.ts — the Android app around an open (ongoing)
 * observation: its route is recorded in the background (lib/tracker.ts) from
 * the moment it's opened until it's closed, and a notification stays in the
 * top bar the whole time — the recorder's own while a route is recorded,
 * otherwise a plain one. When the observation is closed (from the app, the
 * notification, or another device) the route is saved as its track.
 * Nothing here runs in a browser. */

import { isNativeApp } from './native';
import { getObservation, getTrack, saveTrack } from '../db/repository';
import { listActiveObservations } from './voice-assistant';
import { listDrafts } from './draft';
import { closeAtOf, hhmm } from './auto-close';
import { entriesOf } from './observation';
import { classify, totalDistanceMeters } from './gps-track';
import { renderTrackPreview } from './track-preview';
import { startTracker, stopTracker, clearTracker, trackerStatus, updateTracker, showActiveNotification, showActiveNotifications, hideActiveNotification, type TrackerState } from './tracker';
import type { Observation, TrackPoint } from '../types';

/** The form's recording and the Settings test aren't an observation's route. */
const isSpecialId = (id: string): boolean => id.startsWith('__');

const AUTO_TRACK_KEY = 'birds-auto-track';

/** Record the route of every observation opened on this phone (default on). */
export function autoTrackEnabled(): boolean {
  try { return localStorage.getItem(AUTO_TRACK_KEY) !== 'off'; } catch { return true; }
}

function titleOf(o: Observation): string {
  return `תצפית פעילה · ${o.locationName || 'ללא מיקום'}`;
}

function detailOf(o: Observation): string {
  const list = entriesOf(o).filter((e) => e.species);
  const start = new Date(o.startTime || o.dateTime).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
  const closes = ` · נסגרת ב-${hhmm(closeAtOf(o))}`;
  if (!list.length) return `מ-${start}${closes} · עדיין אין מינים`;
  const names = list.slice(0, 5).map((e) => (e.quantity > 1 ? `${e.species} ×${e.quantity}` : e.species)).join(', ');
  return `מ-${start}${closes} · ${list.length} מינים: ${names}${list.length > 5 ? '…' : ''}`;
}

/** Adds the recorded points to the observation's track (keeping a route
 * recorded earlier, e.g. before a pause) and saves it. */
export async function saveRecordedPoints(obsId: string, recorded: TrackPoint[]): Promise<void> {
  const obs = await getObservation(obsId);
  if (!obs) return; // deleted meanwhile
  // closed by itself (lib/auto-close.ts) while still recording — the route ends when it closed
  if (obs.status === 'completed' && obs.endTime) {
    const end = new Date(obs.endTime).getTime() + 60_000;
    recorded = recorded.filter((p) => p.t <= end);
  }
  const existing = await getTrack(obsId);
  const old = existing && !existing.deleted ? existing.points : [];
  const seen = new Set(old.map((p) => p.t));
  const points = [...old, ...recorded.filter((p) => !seen.has(p.t))].sort((a, b) => a.t - b.t);
  if (points.length < 2) return;
  const segments = classify(points);
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const reportPins = existing && !existing.deleted ? existing.reportPins : undefined;
  await saveTrack({
    id: obsId,
    points,
    segments,
    startedAt: new Date(first.t).toISOString(),
    endedAt: new Date(last.t).toISOString(),
    durationMs: last.t - first.t,
    distanceMeters: totalDistanceMeters(points),
    reportPins,
    previewImage: renderTrackPreview(segments, reportPins) ?? undefined,
    updatedAt: '',
  });
}

/** Stops recording (if it still runs) and saves what was recorded. */
async function finish(state: TrackerState): Promise<void> {
  // stop() also hands back every point recorded (and is harmless if stopped)
  const final = await stopTracker();
  const obsId = final.obsId || state.obsId;
  if (obsId && !isSpecialId(obsId)) await saveRecordedPoints(obsId, final.points ?? []);
  await clearTracker();
}

/** Starts recording the observation's route. false = no location permission. */
export async function startObservationTracking(o: Observation): Promise<boolean> {
  if (!isNativeApp()) return false;
  const st = await trackerStatus();
  if (st.running && st.obsId === o.id) return true;
  if (st.running && isSpecialId(st.obsId)) return false; // the form (or the Settings test) is recording
  if (st.obsId && st.obsId !== o.id) await finish(st);
  const ok = await startTracker(o.id, titleOf(o), detailOf(o));
  // the recorder now shows this one; the notification is redrawn for the
  // others still open (it used to be hidden, losing them from the top)
  if (ok) await refreshActiveObservation().catch(() => undefined);
  return ok;
}

/** "עצירת המסלול" from the app — the observation itself stays open. */
export async function stopObservationTracking(): Promise<void> {
  const st = await trackerStatus();
  if (st.obsId && !isSpecialId(st.obsId)) await finish(st);
  await refreshActiveObservation();
}

/** For the voice-assistant window: is this observation's route recorded? */
export async function trackingInfo(obsId: string): Promise<{ running: boolean; distance: number } | null> {
  if (!isNativeApp()) return null;
  const st = await trackerStatus();
  return { running: st.running && st.obsId === obsId, distance: st.obsId === obsId ? st.distance : 0 };
}

/** The newest unsaved observation in the form (a draft from the last 3 days), as the notification shows it. */
type OpenItem = { obsId: string; title: string; text: string; chip: string; since: number; savedAt?: string };

/** Observations started in the form and not saved yet (last 3 days). */
function openDrafts(): OpenItem[] {
  return listDrafts().filter((x) => Date.now() - new Date(x.savedAt).getTime() < 3 * 86_400_000).map((d) => {
    const species = d.fields.entries.filter((e) => e.species);
    const since = new Date(d.fields.dateTime || d.savedAt).getTime() || Date.now();
    const at = new Date(since).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
    const names = species.slice(0, 5).map((e) => (e.quantity > 1 ? `${e.species} ×${e.quantity}` : e.species)).join(', ');
    return {
      obsId: `draft:${d.id}`,
      title: `תצפית פתוחה שלא נשמרה · ${d.fields.location || 'ללא מיקום'}`,
      text: species.length ? `מ-${at} · ${species.length} מינים: ${names}${species.length > 5 ? '…' : ''}` : `מ-${at} · לחצו כדי להמשיך ולשמור`,
      chip: species.length ? `${species.length} מינים` : 'טיוטה',
      since,
      savedAt: d.savedAt,
    };
  });
}

function itemOf(o: Observation): OpenItem {
  const n = entriesOf(o).filter((e) => e.species).length;
  return { obsId: o.id, title: titleOf(o), text: detailOf(o), chip: n ? `${n} מינים` : 'תצפית', since: new Date(o.startTime || o.dateTime).getTime() };
}

let refreshing: Promise<void> | null = null;

/** Brings the recorder and the notifications in line with the data: saves a
 * route whose observation was closed (or stopped from the notification), and
 * shows every open observation — the one whose route is recorded in the
 * recorder's notification, all the others (and any unsaved form) in the
 * "תצפית פעילה" one, listed by name when there are several. */
export function refreshActiveObservation(): Promise<void> {
  if (!isNativeApp()) return Promise.resolve();
  refreshing ??= (async () => {
    const actives = await listActiveObservations();
    let st = await trackerStatus();
    if (st.obsId && !isSpecialId(st.obsId)) {
      const stillOpen = actives.some((a) => a.id === st.obsId);
      if (!st.running || !stillOpen) {
        await finish(st);
        st = await trackerStatus();
      }
    }
    const recorded = st.running ? actives.find((a) => a.id === st.obsId) : undefined;
    if (recorded) await updateTracker(titleOf(recorded), detailOf(recorded));
    // the form recording its route has its own notification
    const formRecording = st.running && isSpecialId(st.obsId);
    // the form recording its route shows its own notification — only the
    // draft it's on (the one it autosaves, so the newest) is left out here;
    // every other unsaved observation still gets its own
    let drafts = openDrafts();
    if (formRecording && drafts.length) {
      const newest = drafts.reduce((a, b) => ((b.savedAt ?? '') > (a.savedAt ?? '') ? b : a));
      drafts = drafts.filter((d) => d !== newest);
    }
    const items = [...actives.filter((a) => a !== recorded).map(itemOf), ...drafts];
    // each open observation in its own notification (older installs: one listing them all)
    const separate = await showActiveNotifications(items).then(() => true, () => false);
    if (separate) {
      // done
    } else if (!items.length) {
      await hideActiveNotification().catch(() => undefined);
    } else if (items.length === 1) {
      await showActiveNotification(items[0]!).catch(() => undefined);
    } else {
      await showActiveNotification({
        obsId: items[0]!.obsId,
        title: `${items.length} תצפיות פתוחות${recorded ? ' (ועוד אחת שהמסלול שלה מוקלט)' : ''}`,
        text: items.map((x) => `• ${x.title.replace(/^תצפית פעילה · /, '')} — ${x.text}`).join('\n'),
        chip: `${items.length} פתוחות`,
        since: Math.min(...items.map((x) => x.since)),
      }).catch(() => undefined);
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

/** An observation was just opened on this phone (lib/voice-assistant.ts). */
export async function onObservationOpened(id: string): Promise<void> {
  if (!isNativeApp()) return;
  const o = await getObservation(id);
  if (o && o.status === 'active' && autoTrackEnabled()) await startObservationTracking(o).catch(() => false);
  await refreshActiveObservation();
}
