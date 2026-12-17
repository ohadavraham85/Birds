/* lib/species-stats.ts — the numbers behind the home screen's "המינים שלי"
 * card and "ציפור היום", shared with the Android home-screen widgets
 * (lib/widgets.ts) so both always show the same figures. */

import { listObservations, listLocationRows } from '../db/repository';
import { listRegionSpeciesRows } from './regions';
import { speciesStatusTag, isTargetRow } from './species-details-cache';
import { speciesNames } from './observation';
import { isInIsrael } from './israel';
import type { Observation, SpeciesTag } from '../types';

export type SpeciesSetKey = 'all' | 'seen' | 'target' | 'lifers' | 'foreign';

export interface SpeciesStatsInput {
  observations: Observation[];
  /** The species master list, in its usual order. */
  speciesList: string[];
  /** Status badges set by hand in the species tab (SpeciesRow.manualTag). */
  manualTags: Map<string, SpeciesTag>;
  /** Marked "מין מטרה" (alongside their status). */
  targets: Set<string>;
  /** Saved places' points, for an observation that has no point of its own. */
  locationPoints: Map<string, { lat: number; lng: number }>;
}

export async function loadSpeciesStatsInput(): Promise<SpeciesStatsInput> {
  const [observations, speciesRows, locations] = await Promise.all([listObservations(), listRegionSpeciesRows(), listLocationRows()]);
  return {
    observations,
    speciesList: speciesRows.map((r) => r.name),
    manualTags: new Map(speciesRows.flatMap((r) => (r.manualTag ? [[r.name, r.manualTag] as const] : []))),
    targets: new Set(speciesRows.filter(isTargetRow).map((r) => r.name)),
    locationPoints: new Map(locations.flatMap((l) => (l.lat != null && l.lng != null ? [[l.name, { lat: l.lat, lng: l.lng }] as const] : []))),
  };
}

/** By the observation's own point, else its saved place's point. With
 * neither it can't be placed, and counts neither way. */
export function whereObserved(o: Observation, locationPoints: SpeciesStatsInput['locationPoints']): 'israel' | 'abroad' | 'unknown' {
  const own = o.lat != null && o.lng != null && (o.lat !== 0 || o.lng !== 0) ? { lat: o.lat, lng: o.lng } : undefined;
  const point = own ?? locationPoints.get(o.locationName);
  if (!point) return 'unknown';
  return isInIsrael(point.lat, point.lng) ? 'israel' : 'abroad';
}

/** Every species count on the card, as the actual names so a tap can show
 * exactly those species. Target species and lifers follow the same status
 * badge as the species tab (lifer = exactly one observation, unless marked
 * otherwise by hand); "לא מהארץ" = species seen abroad and never in Israel. */
export function computeSpeciesSets(input: SpeciesStatsInput): Record<SpeciesSetKey, string[]> {
  const counts = new Map<string, number>();
  const abroad = new Set<string>();
  const inIsrael = new Set<string>();
  for (const o of input.observations) {
    const where = whereObserved(o, input.locationPoints);
    for (const name of speciesNames(o)) {
      if (!name) continue;
      counts.set(name, (counts.get(name) || 0) + 1);
      if (where === 'abroad') abroad.add(name);
      else if (where === 'israel') inIsrael.add(name);
    }
  }
  const known = [...new Set([...input.speciesList, ...counts.keys()])];
  const withStatus = (tag: SpeciesTag): string[] =>
    known.filter((name) => speciesStatusTag(counts.get(name) || 0, input.manualTags.get(name)) === tag);
  return {
    all: input.speciesList,
    seen: [...counts.keys()],
    target: known.filter((name) => input.targets.has(name)),
    lifers: withStatus('lifer'),
    foreign: [...abroad].filter((name) => !inIsrael.has(name)),
  };
}

/** Deterministic by calendar date (not persisted) — same pick all day, a new
 * one at midnight, no server/storage needed. */
export function pickBirdOfDay(speciesList: string[], now = new Date()): string | null {
  if (!speciesList.length) return null;
  const startOfYear = new Date(now.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((now.getTime() - startOfYear.getTime()) / 86400000);
  return speciesList[dayOfYear % speciesList.length]!;
}
