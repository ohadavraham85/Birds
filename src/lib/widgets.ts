/* lib/widgets.ts — feeds the Android app's home-screen widgets.
 *
 * The widgets (android/app/src/main/java/io/github/ohadavraham85/birds/widgets)
 * can't run the app's code, so the app hands them a ready-to-show snapshot —
 * the texts already in Hebrew, plus a small picture for "ציפור היום" —
 * through a tiny native plugin ("BirdsWidgets"), whenever the data changes
 * and when the app goes to the background. Nothing here runs in a browser. */

import { registerPlugin } from '@capacitor/core';
import { onDataChanged } from '../db/repository';
import { isNativeApp } from './native';
import { entriesOf, entryImages } from './observation';
import { getImageObjectUrl } from './media';
import { getSpeciesDetail } from './species-details-cache';
import { computeSpeciesSets, loadSpeciesStatsInput, pickBirdOfDay } from './species-stats';
import { currentPalette } from './theme';
import type { Observation, ObservationImage } from '../types';

type BirdPhoto = { img: ObservationImage; obsId: string };

interface BirdsWidgetsPlugin {
  update(options: { snapshot: string; birdImage?: string }): Promise<void>;
}
const BirdsWidgets = registerPlugin<BirdsWidgetsPlugin>('BirdsWidgets');

/** What every widget shows; the native side only lays these texts out. */
export interface WidgetSnapshot {
  active: { id: string; title: string; subtitle: string; species: string } | null;
  species: { seen: number; total: number; percent: number; target: number; lifers: number; foreign: number };
  bird: { name: string; en: string; line: string } | null;
  last: { id: string; title: string; when: string; species: string } | null;
  updated: string;
  /** The app's current color set, so the widgets match it. */
  theme: { card: string; text: string; accent: string; accent2: string; dark: boolean };
}

const time = (iso: string): string => new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });

function whenLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  const same = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
  if (same(d, today)) return `היום ${time(iso)}`;
  if (same(d, yesterday)) return `אתמול ${time(iso)}`;
  return d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' });
}

function speciesLine(o: Observation, max = 4): string {
  const list = entriesOf(o).filter((e) => e.species);
  if (!list.length) return 'עדיין אין מינים';
  const shown = list.slice(0, max).map((e) => (e.quantity > 1 ? `${e.species} ×${e.quantity}` : e.species)).join(', ');
  return list.length > max ? `${shown} ועוד ${list.length - max}` : shown;
}

export async function buildWidgetSnapshot(): Promise<{ snapshot: WidgetSnapshot; birdPhoto: BirdPhoto | null }> {
  const input = await loadSpeciesStatsInput();
  const sets = computeSpeciesSets(input);
  const listed = new Set(sets.all);
  const seenListed = sets.seen.filter((n) => listed.has(n)).length;
  const active = input.observations
    .filter((o) => o.status === 'active')
    .sort((a, b) => ((a.startTime || a.dateTime) < (b.startTime || b.dateTime) ? 1 : -1))[0];
  // listObservations() is newest first; an ongoing one isn't "the last" yet.
  const last = input.observations.find((o) => o.status !== 'active');
  const birdName = pickBirdOfDay(input.speciesList);
  let birdPhoto: BirdPhoto | null = null;
  let birdSeen = 0;
  if (birdName) {
    for (const o of input.observations) {
      const entry = entriesOf(o).find((e) => e.species === birdName);
      if (!entry) continue;
      birdSeen++;
      const img = entryImages(entry)[0];
      if (img && !birdPhoto) birdPhoto = { img, obsId: o.id };
    }
  }
  const snapshot: WidgetSnapshot = {
    active: active ? {
      id: active.id,
      title: active.locationName || 'תצפית פעילה',
      subtitle: `מ-${time(active.startTime || active.dateTime)} · ${entriesOf(active).filter((e) => e.species).length} מינים`,
      species: speciesLine(active),
    } : null,
    species: {
      seen: sets.seen.length,
      total: sets.all.length,
      percent: sets.all.length ? Math.round((seenListed / sets.all.length) * 100) : 0,
      target: sets.target.length,
      lifers: sets.lifers.length,
      foreign: sets.foreign.length,
    },
    bird: birdName ? {
      name: birdName,
      en: getSpeciesDetail(birdName).en,
      line: birdSeen ? `נצפה ${birdSeen === 1 ? 'פעם אחת' : `${birdSeen} פעמים`}` : 'עוד לא נצפה',
    } : null,
    last: last ? { id: last.id, title: last.locationName || 'ללא מיקום', when: whenLabel(last.dateTime), species: speciesLine(last) } : null,
    updated: `עודכן ${time(new Date().toISOString())}`,
    theme: (({ card, text, accent, accent2, dark }) => ({ card, text, accent, accent2, dark }))(currentPalette()),
  };
  return { snapshot, birdPhoto };
}

/** A small square JPEG (base64, no prefix) of the photo, for the widget. */
async function thumbnailBase64(img: ObservationImage, obsId: string, size = 320): Promise<string | undefined> {
  const url = await getImageObjectUrl(img, obsId);
  if (!url) return undefined;
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  canvas.getContext('2d')!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.82).replace(/^data:[^,]*,/, '');
}

let lastBirdKey = '';

async function push(): Promise<void> {
  const { snapshot, birdPhoto } = await buildWidgetSnapshot();
  // The picture changes once a day at most — don't re-encode it every time.
  const birdKey = birdPhoto ? `${snapshot.bird?.name}|${birdPhoto.img.localId}` : '';
  let birdImage: string | undefined;
  if (birdKey !== lastBirdKey) {
    birdImage = birdPhoto ? await thumbnailBase64(birdPhoto.img, birdPhoto.obsId).catch(() => undefined) : '';
    lastBirdKey = birdKey;
  }
  await BirdsWidgets.update({ snapshot: JSON.stringify(snapshot), ...(birdImage !== undefined ? { birdImage } : {}) });
}

/** Keeps the widgets current while the app runs: on start, after every data
 * change (debounced) and when the app goes to the background. */
export function startWidgetSync(): void {
  if (!isNativeApp()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (delay = 1500): void => {
    clearTimeout(timer);
    timer = setTimeout(() => { void push().catch((err: unknown) => console.warn('widgets', err)); }, delay);
  };
  schedule(500);
  onDataChanged(() => schedule());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') schedule(0); });
}
