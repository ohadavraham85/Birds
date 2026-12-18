/* lib/regions.ts — species packs ("חבילות מינים") and the active region.
 *
 * Israel is the app's own species list (the stored species rows). A pack
 * (for now: Tanzania, data/packs/tanzania.ts) is bundled reference data that
 * becomes a second list once enabled in Settings. Its species aren't copied
 * into the stored list: a species that's also on the Israeli list keeps its
 * Hebrew name (and its observations, photos and marks), and every other one
 * is known by its English name. A stored row is only written for a pack
 * species when the user edits something on it (description, target mark...),
 * and carries region 'tz' so it never shows up in the Israeli list.
 *
 * The active region decides which list the species tab, the observation
 * form's suggestions, the voice assistant, the home screen's "המינים שלי" and
 * the widgets show. Observations are still one journal — an observation
 * belongs to Tanzania by its point (or by having been logged while Tanzania
 * was active). */

import { TZ_SPECIES, TZ_FAMILIES } from '../data/packs/tanzania';
import { IL_EBIRD, IL_OTHER } from '../data/packs/israel-abundance';
import { IL_SEASON } from '../data/packs/israel-seasons';
import { SPECIES_DETAILS } from '../data/species-data';
import { getSetting, setSetting, listSpeciesRows, listSpeciesRowsWithDeleted, setSpeciesRowRegionResolver, listTagRows, addTag } from '../db/repository';
import { isInIsrael } from './israel';
import { toast } from './ui';
import type { Observation, SpeciesDetail, SpeciesRow } from '../types';

export type Region = 'il' | 'tz';
export const REGION_LABELS: Record<Region, string> = { il: 'ישראל', tz: 'טנזניה' };

export interface PackSpecies {
  /** The key the app knows it by: the Hebrew name when it's also on the Israeli list, else the English name. */
  name: string;
  en: string;
  sci: string;
  family: string;
  /** Hebrew name, when the species is on the Israeli list too. */
  he: string;
  /** Reported on the northern circuit (Serengeti, Ngorongoro, Tarangire, Manyara, Arusha) — 100+ eBird records there. */
  northern: boolean;
  accidental: boolean;
  endemic: boolean;
  introduced: boolean;
  /** eBird records (via GBIF, 2000 on) in all of Tanzania / in the northern circuit. */
  tzRecords: number;
  northRecords: number;
}

/** How often a species is reported — from its eBird record count. */
export type Abundance = 'vcommon' | 'common' | 'uncommon' | 'rare' | 'vrare' | 'vagrant' | 'none';
export const ABUNDANCE_LABELS: Record<Abundance, string> = {
  vcommon: 'נפוץ מאוד', common: 'נפוץ', uncommon: 'לא נפוץ', rare: 'נדיר', vrare: 'נדיר מאוד', vagrant: 'מזדמן', none: 'לא דווח באזור',
};
/** Display order, most common first. */
export const ABUNDANCE_ORDER: Abundance[] = ['vcommon', 'common', 'uncommon', 'rare', 'vrare', 'vagrant', 'none'];
/** Record-count cut-offs for very common / common / uncommon / rare. The
 * northern circuit holds ~70% of Tanzania's records, so its cut-offs are lower. */
const CUTOFFS = { all: [5000, 1000, 150, 10], north: [3500, 700, 100, 7] } as const;

export type TzScope = 'north' | 'all';

const TZ: PackSpecies[] = TZ_SPECIES
  .filter(([, , , flags]) => !flags.includes('H')) // hypothetical — not actually recorded
  .map(([en, sci, fam, flags, he, tzRecords, northRecords]) => ({
    name: he || en, en, sci, family: TZ_FAMILIES[fam] ?? '', he,
    northern: flags.includes('N'), accidental: flags.includes('A'), endemic: flags.includes('E'), introduced: flags.includes('I'),
    tzRecords, northRecords,
  }));
const tzByName = new Map(TZ.map((s) => [s.name, s]));
/** Pack species that aren't on the Israeli list (known by their English name). */
const TZ_ONLY = new Set(TZ.filter((s) => !s.he).map((s) => s.name));
/** Lower-cased English / scientific / Hebrew name → the species' key, for resolving a typed name. */
const tzLookup = new Map<string, string>();
for (const s of TZ) for (const k of [s.en, s.sci, s.he, s.name]) if (k) tzLookup.set(k.toLowerCase(), s.name);

export const TZ_SPECIES_COUNT = TZ.length;
export const TZ_NORTHERN_COUNT = TZ.filter((s) => s.northern).length;
export const TZ_SHARED_COUNT = TZ.filter((s) => s.he).length;

let tzEnabled = false;
let active: Region = 'il';
let autoSwitch = true;

// repository's edit functions create a missing row for a pack species, tagged with its region
setSpeciesRowRegionResolver((name) => (tzEnabled && TZ_ONLY.has(name) ? 'tz' : undefined));

export async function loadRegionSettings(): Promise<void> {
  tzEnabled = await getSetting<boolean>('packTanzania', false);
  autoSwitch = await getSetting<boolean>('regionAutoSwitch', true);
  const saved = await getSetting<Region>('activeRegion', 'il');
  active = tzEnabled && saved === 'tz' ? 'tz' : 'il';
}

export function isTanzaniaEnabled(): boolean { return tzEnabled; }
export function activeRegion(): Region { return active; }
export function isRegionAutoSwitch(): boolean { return autoSwitch; }

function announce(): void {
  window.dispatchEvent(new CustomEvent('birds:region-changed', { detail: active }));
}

export async function setTanzaniaEnabled(on: boolean): Promise<void> {
  tzEnabled = on;
  await setSetting('packTanzania', on);
  if (!on && active === 'tz') { active = 'il'; await setSetting('activeRegion', 'il'); }
  announce();
}

export async function setActiveRegion(region: Region): Promise<void> {
  if (region === 'tz' && !tzEnabled) return;
  if (region === active) return;
  active = region;
  await setSetting('activeRegion', region);
  announce();
}

export async function setRegionAutoSwitch(on: boolean): Promise<void> {
  autoSwitch = on;
  await setSetting('regionAutoSwitch', on);
}

/** With the pack on and auto-switch allowed: when the app opens (or comes
 * back to the screen) in Tanzania, switch to the Tanzania list, and back to
 * Israel's once home — only with location permission already given, and from
 * a recent fix, so it never prompts or wakes the GPS just for this. */
export function startRegionAutoSwitch(): void {
  const check = async (): Promise<void> => {
    if (!tzEnabled || !autoSwitch || !('geolocation' in navigator)) return;
    try {
      const perm = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
      if (perm && perm.state !== 'granted') return;
    } catch { /* no Permissions API — getCurrentPosition with a cached fix won't prompt where permission was given */ }
    navigator.geolocation.getCurrentPosition((pos) => {
      const { latitude: lat, longitude: lng } = pos.coords;
      const here: Region | null = isInTanzania(lat, lng) ? 'tz' : isInIsrael(lat, lng) ? 'il' : null;
      if (!here || here === active) return;
      void setActiveRegion(here).then(() => {
        toast(here === 'tz' ? 'אתה בטנזניה: עברתי לרשימת המינים של טנזניה' : 'חזרת לישראל: עברתי לרשימת המינים של ישראל', false, 5000);
      });
    }, () => undefined, { enableHighAccuracy: false, maximumAge: 30 * 60_000, timeout: 20_000 });
  };
  setTimeout(() => void check(), 4000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void check(); });
}

/** Tags a new observation gets while the Tanzania list is active (instead of "כללי"). */
const TZ_TAGS: { name: string; color: string }[] = [
  { name: 'חו״ל', color: '#6a4fb3' },
  { name: 'טנזניה', color: '#e0661b' },
];
/** "חו״ל", "חו"ל" and "חול" are the same tag. */
const tagKey = (s: string): string => s.replace(/["'״׳\s]/g, '');

/** The tags a new observation starts with in Tanzania — an existing tag of
 * that name is used as is (whatever its spelling), a missing one is created. */
export async function ensureTanzaniaTags(): Promise<string[]> {
  const tags = await listTagRows();
  const out: string[] = [];
  for (const t of TZ_TAGS) {
    const existing = tags.find((row) => tagKey(row.name) === tagKey(t.name));
    if (existing) { out.push(existing.name); continue; }
    await addTag(t.name, t.color, 'tagGeneric');
    out.push(t.name);
  }
  return out;
}

/** Tanzania's mainland and Zanzibar/Pemba, as a box. */
export function isInTanzania(lat: number, lng: number): boolean {
  return lat >= -11.8 && lat <= -0.95 && lng >= 29.3 && lng <= 40.6;
}

/** Where an observation belongs: its own point first, else the region it was logged in. */
export function observationRegion(o: Pick<Observation, 'lat' | 'lng' | 'region'>): Region {
  if (o.lat != null && o.lng != null) return isInTanzania(o.lat, o.lng) ? 'tz' : 'il';
  return o.region === 'tz' ? 'tz' : 'il';
}

/** The observations that count for the active region's species stats — with
 * the Tanzania pack on, Israel's stats leave out the Tanzania trip and
 * Tanzania's count only it. Without the pack, everything (as before). */
export function regionObservations<T extends Pick<Observation, 'lat' | 'lng' | 'region'>>(list: T[]): T[] {
  if (!tzEnabled) return list;
  return list.filter((o) => observationRegion(o) === active);
}

export function packSpecies(name: string): PackSpecies | undefined {
  return tzEnabled ? tzByName.get(name) : undefined;
}

/** Reference data for a species that only the pack knows (not on the Israeli list). */
export function packDetail(name: string): SpeciesDetail | undefined {
  if (!TZ_ONLY.has(name)) return undefined;
  const s = tzByName.get(name)!;
  return { he: '', en: s.en, sci: s.sci, family: s.family };
}

/** Is this stored row part of the Israeli list (vs. a pack species' row)? */
function isIsraeliRow(row: SpeciesRow): boolean {
  return row.region !== 'tz' && !TZ_ONLY.has(row.name);
}

/** The species rows of a region's list — for Tanzania, every pack species
 * (its stored row when it has one, else a bare one) plus species the user
 * added by hand while Tanzania was active, minus ones they deleted. */
export async function listRegionSpeciesRows(region: Region = active): Promise<SpeciesRow[]> {
  if (region === 'il' || !tzEnabled) return (await listSpeciesRows()).filter(isIsraeliRow);
  const stored = new Map((await listSpeciesRowsWithDeleted()).map((r) => [r.name, r]));
  const out: SpeciesRow[] = [];
  for (const s of TZ) {
    const row = stored.get(s.name);
    if (row?.deleted) continue;
    out.push(row ?? { name: s.name, updatedAt: '' });
  }
  for (const row of stored.values()) if (row.region === 'tz' && !row.deleted && !tzByName.has(row.name)) out.push(row);
  return out;
}

export async function listRegionSpecies(region: Region = active): Promise<string[]> {
  return (await listRegionSpeciesRows(region)).map((r) => r.name);
}

/** Every name an observation may use: the Israeli list plus the enabled packs. */
export async function listAllKnownSpecies(): Promise<string[]> {
  const names = new Set((await listSpeciesRows()).map((r) => r.name));
  if (tzEnabled) for (const s of TZ) names.add(s.name);
  return [...names];
}

/** A typed name → the species' key: exact first, then (with Tanzania on) by its English / scientific / Hebrew name, ignoring case. */
export function resolveSpeciesName(typed: string, known: readonly string[]): string | null {
  const t = typed.trim();
  if (!t) return null;
  if (known.includes(t)) return t;
  if (!tzEnabled) return null;
  const hit = tzLookup.get(t.toLowerCase());
  return hit && known.includes(hit) ? hit : null;
}

/** How a species is titled in the active region: in Tanzania the English name
 * first (that's what guides there use) with the Hebrew under it, when it has one. */
export function speciesTitle(name: string, en: string): { primary: string; secondary: string } {
  if (active === 'tz') {
    const p = packSpecies(name);
    if (p) return { primary: p.en, secondary: p.he };
    return { primary: en || name, secondary: en ? name : '' };
  }
  return { primary: name, secondary: en };
}

/** Text a species search should match: every name it goes by. */
export function speciesSearchText(name: string, en = '', sci = ''): string {
  const p = tzEnabled ? tzByName.get(name) : undefined;
  return `${name} ${en} ${sci} ${p ? `${p.en} ${p.sci}` : ''}`.toLowerCase();
}

/** Options for a species autocomplete (lib/combo.ts): with Tanzania active,
 * match every name a species goes by and show the English name first. */
export function speciesComboOptions(): { searchText?: (s: string) => string; label?: (s: string) => string } {
  if (!tzEnabled) return {};
  return {
    searchText: (s) => { const d = SPECIES_DETAILS[s]; return speciesSearchText(s, d?.en, d?.sci); },
    label: (s) => {
      if (active !== 'tz') return s;
      const p = tzByName.get(s);
      return p ? (p.he ? `${p.en} · ${p.he}` : p.en) : s;
    },
  };
}

/** A pack species' abundance in the northern circuit or all of Tanzania, from its eBird record count. */
export function packAbundance(name: string, scope: TzScope): { level: Abundance; label: string; records: number } | null {
  const p = packSpecies(name);
  if (!p) return null;
  const records = scope === 'north' ? p.northRecords : p.tzRecords;
  const [vc, c, u, r] = CUTOFFS[scope];
  const level: Abundance = scope === 'north' && records === 0 ? 'none'
    : p.accidental && records < r ? 'vagrant'
    : records >= vc ? 'vcommon' : records >= c ? 'common' : records >= u ? 'uncommon' : records >= r ? 'rare' : 'vrare';
  return { level, label: ABUNDANCE_LABELS[level], records };
}

/** Record-count cut-offs in Israel — about three times Tanzania's eBird data. */
const IL_CUTOFFS = [15000, 3000, 450, 30] as const;

/** An Israeli-list species' abundance, by its scientific name, from its eBird
 * record count. Species eBird hides or barely has get a rough estimate from
 * other sources, capped at "rare". */
export function israelAbundance(sci: string | undefined): { level: Abundance; label: string; records: number; estimated: boolean } | null {
  if (!sci) return null;
  const eb = IL_EBIRD[sci];
  const other = IL_OTHER[sci];
  if (eb === undefined && other === undefined) return null;
  const estimated = eb === undefined;
  const records = eb ?? other;
  const [vc, c, u, r] = IL_CUTOFFS;
  const level: Abundance = estimated
    ? (records >= r ? 'rare' : records > 0 ? 'vrare' : 'vagrant')
    : records >= vc ? 'vcommon' : records >= c ? 'common' : records >= u ? 'uncommon' : records >= r ? 'rare' : records > 5 ? 'vrare' : 'vagrant';
  return { level, label: ABUNDANCE_LABELS[level], records, estimated };
}

/** Seasonal status in Israel. */
export type Season = 'resident' | 'breeder' | 'summer' | 'winter' | 'passage';
export const SEASON_LABELS: Record<Season, string> = {
  resident: 'יציב', breeder: 'מקנן', summer: 'מקייץ', winter: 'חורף', passage: 'חולף',
};
export const SEASON_ORDER: Season[] = ['resident', 'breeder', 'summer', 'winter', 'passage'];

/** An Israeli-list species' seasonal status — from how its eBird reports spread
 * over the year (resident / summer visitor both count as breeding). */
export function israelSeasons(sci: string | undefined): Season[] {
  const code = sci ? IL_SEASON[sci] : undefined;
  if (!code) return [];
  const out: Season[] = [];
  if (code.includes('R')) out.push('resident', 'breeder');
  if (code.includes('S')) out.push('summer', 'breeder');
  if (code.includes('W')) out.push('winter');
  if (code.includes('P')) out.push('passage');
  return out;
}

/** Short marks shown next to a pack species (endemic, rare...). */
export function packBadges(name: string): string[] {
  const p = packSpecies(name);
  if (!p) return [];
  const out: string[] = [];
  if (p.endemic) out.push('אנדמי לטנזניה');
  if (p.introduced) out.push('הובא ע״י האדם');
  return out;
}
