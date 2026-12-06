/* lib/nearby-sites.ts — "אתה ליד אתר צפרות": the Android app notifies when
 * you come within a chosen radius (default 1 km) of a place where you
 * reported observations, even with the app closed (the phone's own
 * geofencing — android/…/nearby/NearbySites.java). This file builds the list
 * of places with the line the notification shows, and the settings. */

import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from './native';
import { loadSpeciesStatsInput } from './species-stats';
import { entriesOf } from './observation';
import { onDataChanged } from '../db/repository';
import type { Observation } from '../types';

export interface NearbyStatus {
  enabled: boolean;
  radius: number;
  /** Location "all the time" granted (needed with the app closed). */
  permission: boolean;
  foreground: boolean;
  sites: number;
  registered: number;
  muted: number;
  error: string;
}

const Nearby = registerPlugin<{
  setSites(o: { sites: string }): Promise<void>;
  configure(o: { enabled?: boolean; radius?: number; clearMuted?: boolean }): Promise<NearbyStatus>;
  status(): Promise<NearbyStatus>;
  requestBackground(): Promise<NearbyStatus>;
}>('NearbySites');

export const nearbyStatus = (): Promise<NearbyStatus> => Nearby.status();
export const configureNearby = (o: { enabled?: boolean; radius?: number; clearMuted?: boolean }): Promise<NearbyStatus> => Nearby.configure(o);
export const requestNearbyPermission = (): Promise<NearbyStatus> => Nearby.requestBackground();

interface Site { id: string; name: string; lat: number; lng: number; text: string }

const shortDate = (iso: string): string => new Date(iso).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' });

/** One entry per place you reported from (same name = same place). */
export async function buildSites(): Promise<Site[]> {
  const input = await loadSpeciesStatsInput();
  const pointOf = (o: Observation): { lat: number; lng: number } | null =>
    o.lat != null && o.lng != null && (o.lat !== 0 || o.lng !== 0) ? { lat: o.lat, lng: o.lng } : input.locationPoints.get(o.locationName) ?? null;
  const groups = new Map<string, Observation[]>();
  for (const o of input.observations) {
    const p = pointOf(o);
    if (!p) continue;
    const key = o.locationName.trim() || `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(o);
  }
  const sites: Site[] = [];
  for (const [key, list] of groups) {
    list.sort((a, b) => (a.dateTime < b.dateTime ? 1 : -1));
    const p = input.locationPoints.get(list[0]!.locationName) ?? pointOf(list[0]!)!;
    const counts = new Map<string, number>();
    for (const o of list) for (const e of entriesOf(o)) if (e.species) counts.set(e.species, (counts.get(e.species) || 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
    const visits = list.length === 1 ? 'פעם אחת' : `${list.length} פעמים`;
    const birds = top.length ? ` נצפו כאן: ${top.slice(0, 4).join(', ')}${top.length > 4 ? ` ועוד ${top.length - 4}` : ''}.` : '';
    sites.push({
      id: key, // by name — stays the same when a new visit lands a few meters away
      name: list[0]!.locationName.trim() || key,
      lat: +p.lat.toFixed(6),
      lng: +p.lng.toFixed(6),
      text: `צפית כאן ${visits}, לאחרונה ב-${shortDate(list[0]!.dateTime)}.${birds} שווה לקפוץ לבדוק מה יש שם היום!`,
    });
  }
  return sites;
}

/** Hands the current list of places to the phone (only while turned on). */
export async function syncNearbySites(force = false): Promise<void> {
  if (!isNativeApp()) return;
  const st = await Nearby.status();
  if (!st.enabled && !force) return;
  await Nearby.setSites({ sites: JSON.stringify(await buildSites()) });
}

/** On start, and a while after the data changes. */
export function startNearbySync(): void {
  if (!isNativeApp()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = (ms: number): void => { clearTimeout(timer); timer = setTimeout(() => { void syncNearbySites().catch(() => undefined); }, ms); };
  later(4000);
  onDataChanged(() => later(15000));
}
