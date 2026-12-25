/* views/home.ts — מסך הבית: נקודת המוצא והחזרה הראשית של האפליקציה.
 * כולל את "ציפור היום" (מין שנבחר אוטומטית ומשתנה מדי יום, עם תמונה אם יש
 * ופרטים מכרטיס המין; לחיצה פותחת את הכרטיס המלא בטאב "מינים") ואת לוח
 * הסטטיסטיקה (שהיה בעבר טאב נפרד) — מספרי-על, פילוח לפי מין/מיקום/תגית
 * ומגמה שנתית, עם סינון לפי שנה/חודש/טווח מותאם, פלטת צבעים מגוונת בגרפים,
 * ולחיצה על כל נתון שמפנה ליומן/ללוח השנה המסונן. חוזרים למסך הזה תמיד
 * באותו מצב סינון/גרפים וגלילה שהיו כשיצאת ממנו (למשל אחרי לחיצה על גרף). */

import { listObservations, listAllMedia, listLocationRows, getSetting, setSetting } from '../db/repository';
import { listRegionSpeciesRows, regionObservations, activeRegion, isTanzaniaEnabled, setActiveRegion } from '../lib/regions';
import { getSpeciesDetail, isTargetRow } from '../lib/species-details-cache';
import { generalGroupOf, NO_GROUP } from '../data/species-groups';
import { speciesNames, speciesLabel, entriesOf, entryImages } from '../lib/observation';
import { getImageObjectUrl } from '../lib/media';
import { escapeHtml } from '../lib/markdown';
import { fmtDateTime, showModal, toast } from '../lib/ui';
import { icon, type IconName } from '../lib/icons';
import { listDrafts, clearDraft } from '../lib/draft';
import { openVoiceAssistant, voiceAssistantBarHtml } from '../lib/voice-assistant-modal';
import { qs, input } from '../lib/dom';
import { navigate } from '../main';
import { loadDashLayout, resetDashLayout, dashGridHtml, wireDashGrid, type DashWidget } from '../lib/dashboard-layout';
import type { Observation, ObservationImage, SpeciesTag } from '../types';
import { computeSpeciesSets, pickBirdOfDay as pickBirdOfDayFor, whereObserved as whereObservedWith, type SpeciesSetKey } from '../lib/species-stats';

type BreakdownKind = 'species' | 'location' | 'tag';
type ChartMode = 'bar' | 'pie';
type RangeMode = 'all' | 'year' | 'month' | 'custom';

/** Qualitative, mutually-distinguishable palette (not just shades of the
 * accent color) — reused across bars, donut segments and legends. */
const PALETTE = [
  '#4c72b0', '#dd8452', '#55a868', '#c44e52', '#8172b3',
  '#937860', '#da8bc3', '#8c8c8c', '#ccb974', '#64b5cd',
];
function colorFor(i: number): string {
  return PALETTE[i % PALETTE.length]!;
}

let container: HTMLElement;
let allObservations: Observation[] = [];
let speciesMasterList: string[] = [];
/** Status badges set by hand in the species tab (SpeciesRow.manualTag). */
let manualTags = new Map<string, SpeciesTag>();
/** Marked "מין מטרה" (SpeciesRow.target). */
let targets = new Set<string>();
/** Saved places' points, for an observation that has no point of its own. */
let locationPoints = new Map<string, { lat: number; lng: number }>();
/** Gallery photos tagged with a species directly (no observation link) —
 * first one per species, used as a fallback photo when a species has no
 * observation photo yet. */
let orphanPhotoBySpecies: Record<string, ObservationImage> = {};
const chartMode: Record<BreakdownKind, ChartMode> = { species: 'pie', location: 'bar', tag: 'bar' };
let yearMode: 'bar' | 'line' = 'bar';

let rangeMode: RangeMode = 'all';
let rangeYear = new Date().getFullYear();
let rangeMonth = new Date().getMonth() + 1;
let customFrom = '';
let customTo = '';

export function init(el: HTMLElement): void {
  container = el;
  container.innerHTML = `<h2>בית</h2><div id="home-body"></div>`;
  const body = qs(container, '#home-body');
  body.addEventListener('click', onClick);
  body.addEventListener('change', onChange);
}

export async function activate(): Promise<void> {
  allObservations = await listObservations();
  const speciesRows = await listRegionSpeciesRows();
  speciesMasterList = speciesRows.map((r) => r.name);
  manualTags = new Map(speciesRows.flatMap((r) => (r.manualTag ? [[r.name, r.manualTag] as const] : [])));
  targets = new Set(speciesRows.filter(isTargetRow).map((r) => r.name));
  locationPoints = new Map((await listLocationRows()).flatMap((l) =>
    (l.lat != null && l.lng != null ? [[l.name, { lat: l.lat, lng: l.lng }] as const] : [])));
  goalsSettings = await getSetting<GoalsSettings>('birdingGoals', DEFAULT_GOALS_SETTINGS);
  await loadDashLayout();
  orphanPhotoBySpecies = {};
  for (const m of await listAllMedia()) {
    if (m.obsId || !m.species || orphanPhotoBySpecies[m.species]) continue;
    orphanPhotoBySpecies[m.species] = { localId: m.id, name: m.name, remoteId: m.remoteId };
  }
  render();
}

/* ---------- Bird of the Day ---------- */

function pickBirdOfDay(): string | null {
  return pickBirdOfDayFor(speciesMasterList);
}

function firstPhotoForSpecies(name: string): { img: ObservationImage; obsId: string } | null {
  for (const o of allObservations) {
    for (const entry of entriesOf(o)) {
      if (entry.species !== name) continue;
      const imgs = entryImages(entry);
      if (imgs.length) return { img: imgs[0]!, obsId: o.id };
    }
  }
  const orphan = orphanPhotoBySpecies[name];
  if (orphan) return { img: orphan, obsId: '' };
  return null;
}

function birdOfDayHtml(): string {
  const name = pickBirdOfDay();
  if (!name) return '';
  const d = getSpeciesDetail(name);
  const seenCount = allObservations.filter((o) => speciesNames(o).includes(name)).length;
  return `
    <button type="button" class="bod-card" id="bod-card" data-name="${escapeHtml(name)}">
      <span class="bod-eyebrow">${icon('compass')} ציפור היום</span>
      <div class="bod-media" id="bod-media">${icon('bird', 'bod-fallback-icon')}</div>
      <div class="bod-info">
        <div class="bod-info-main">
          <span class="bod-he">${escapeHtml(d.he)}</span>
          ${d.en ? `<span class="bod-en" dir="ltr">${escapeHtml(d.en)}</span>` : ''}
          ${d.family ? `<span class="bod-family">${escapeHtml(d.family)}</span>` : ''}
          ${seenCount ? `<span class="bod-seen">${icon('journal')} נצפה ${seenCount} פעמים על ידך</span>` : `<span class="bod-seen bod-not-seen">עוד לא נצפה על ידך</span>`}
        </div>
        <span class="bod-chevron">›</span>
      </div>
    </button>`;
}

function renderBirdOfDayPhoto(): void {
  const name = pickBirdOfDay();
  if (!name) return;
  const media = container.querySelector<HTMLElement>('#bod-media');
  if (!media) return;
  const photo = firstPhotoForSpecies(name);
  if (!photo) return;
  void getImageObjectUrl(photo.img, photo.obsId).then((url) => {
    if (!url) return;
    media.innerHTML = '';
    const el = document.createElement('img');
    el.src = url;
    el.alt = name;
    media.appendChild(el);
  });
}

/* ---------- On This Day ---------- */

/** The most recent past-year observation whose month/day matches today, if any. */
function pickOnThisDay(): Observation | null {
  const today = new Date();
  const mm = today.getMonth();
  const dd = today.getDate();
  const matches = allObservations.filter((o) => {
    const d = new Date(o.dateTime);
    return d.getMonth() === mm && d.getDate() === dd && d.getFullYear() < today.getFullYear();
  });
  if (!matches.length) return null;
  matches.sort((a, b) => new Date(b.dateTime).getFullYear() - new Date(a.dateTime).getFullYear());
  return matches[0]!;
}

function firstPhotoForObservation(o: Observation): { img: ObservationImage; obsId: string } | null {
  for (const entry of entriesOf(o)) {
    const imgs = entryImages(entry);
    if (imgs.length) return { img: imgs[0]!, obsId: o.id };
  }
  return null;
}

function yearsAgoLabel(dateTime: string): string {
  const years = new Date().getFullYear() - new Date(dateTime).getFullYear();
  return years === 1 ? 'לפני שנה' : `לפני ${years} שנים`;
}

function onThisDayHtml(): string {
  const obs = pickOnThisDay();
  if (!obs) return '';
  const name = speciesLabel(obs) || 'ללא מין';
  const dateLabel = new Date(obs.dateTime).toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `
    <button type="button" class="otd-card" id="otd-card" data-id="${obs.id}">
      <div class="otd-media" id="otd-media">${icon('clock', 'otd-fallback-icon')}</div>
      <div class="otd-info">
        <span class="otd-eyebrow">${icon('clock')} בתאריך זה בהיסטוריה</span>
        <span class="otd-when">${yearsAgoLabel(obs.dateTime)}, ${dateLabel}</span>
        <span class="otd-species">${escapeHtml(name)}</span>
        ${obs.locationName ? `<span class="otd-location">${escapeHtml(obs.locationName)}</span>` : ''}
      </div>
      <span class="otd-chevron">›</span>
    </button>`;
}

function renderOnThisDayPhoto(): void {
  const obs = pickOnThisDay();
  if (!obs) return;
  const media = container.querySelector<HTMLElement>('#otd-media');
  if (!media) return;
  const photo = firstPhotoForObservation(obs);
  if (!photo) return;
  void getImageObjectUrl(photo.img, photo.obsId).then((url) => {
    if (!url) return;
    media.innerHTML = '';
    const el = document.createElement('img');
    el.src = url;
    el.alt = '';
    media.appendChild(el);
  });
}

/* ---------- range filter ---------- */

function filteredObservations(): Observation[] {
  if (rangeMode === 'year') {
    return allObservations.filter((o) => new Date(o.dateTime).getFullYear() === rangeYear);
  }
  if (rangeMode === 'month') {
    return allObservations.filter((o) => {
      const d = new Date(o.dateTime);
      return d.getFullYear() === rangeYear && d.getMonth() + 1 === rangeMonth;
    });
  }
  if (rangeMode === 'custom') {
    return allObservations.filter((o) => {
      const iso = o.dateTime.slice(0, 10);
      return (!customFrom || iso >= customFrom) && (!customTo || iso <= customTo);
    });
  }
  return allObservations;
}

/** Converts whichever range filter is currently selected on the home screen
 * into concrete YYYY-MM-DD bounds, so the "תצפיות" stats tile can hand the
 * journal an equivalent date-range filter (empty strings = unbounded). */
function activeRangeAsDates(): { from: string; to: string } {
  const pad = (n: number): string => String(n).padStart(2, '0');
  if (rangeMode === 'year') return { from: `${rangeYear}-01-01`, to: `${rangeYear}-12-31` };
  if (rangeMode === 'month') {
    const lastDay = new Date(rangeYear, rangeMonth, 0).getDate();
    return { from: `${rangeYear}-${pad(rangeMonth)}-01`, to: `${rangeYear}-${pad(rangeMonth)}-${pad(lastDay)}` };
  }
  if (rangeMode === 'custom') return { from: customFrom, to: customTo };
  return { from: '', to: '' };
}

function availableYears(): number[] {
  const years = new Set(allObservations.map((o) => new Date(o.dateTime).getFullYear()).filter((y) => !isNaN(y)));
  const current = new Date().getFullYear();
  years.add(current);
  return [...years].sort((a, b) => b - a);
}

const MONTH_NAMES = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

function rangeBarHtml(): string {
  const years = availableYears();
  return `
    <div class="home-range-bar">
      <select id="home-range-mode" class="filter-sel">
        <option value="all" ${rangeMode === 'all' ? 'selected' : ''}>כל הזמן</option>
        <option value="year" ${rangeMode === 'year' ? 'selected' : ''}>שנה</option>
        <option value="month" ${rangeMode === 'month' ? 'selected' : ''}>חודש</option>
        <option value="custom" ${rangeMode === 'custom' ? 'selected' : ''}>טווח מותאם</option>
      </select>
      ${rangeMode === 'year' || rangeMode === 'month' ? `
        <select id="home-range-year" class="filter-sel">
          ${years.map((y) => `<option value="${y}" ${y === rangeYear ? 'selected' : ''}>${y}</option>`).join('')}
        </select>` : ''}
      ${rangeMode === 'month' ? `
        <select id="home-range-month" class="filter-sel">
          ${MONTH_NAMES.map((m, i) => `<option value="${i + 1}" ${i + 1 === rangeMonth ? 'selected' : ''}>${m}</option>`).join('')}
        </select>` : ''}
      ${rangeMode === 'custom' ? `
        <input type="date" id="home-range-from" value="${customFrom}">
        <span class="home-range-sep">–</span>
        <input type="date" id="home-range-to" value="${customTo}">` : ''}
    </div>`;
}

/* ---------- "המינים שלי" ---------- */

function whereObserved(o: Observation): 'israel' | 'abroad' | 'unknown' {
  return whereObservedWith(o, locationPoints);
}

function speciesSets(): Record<SpeciesSetKey, string[]> {
  return computeSpeciesSets({ observations: regionObservations(allObservations), speciesList: speciesMasterList, manualTags, targets, locationPoints });
}

function mySpeciesHtml(): string {
  const sets = speciesSets();
  const listed = new Set(sets.all);
  const seenListed = sets.seen.filter((n) => listed.has(n)).length;
  const pct = sets.all.length ? Math.round((seenListed / sets.all.length) * 100) : 0;
  const n = (v: number): string => v.toLocaleString('he-IL');
  const tile = (key: SpeciesSetKey, label: string, iconName: IconName): string => `
    <button type="button" class="my-sp-tile" data-sp-set="${key}">
      <span class="my-sp-icon">${icon(iconName)}</span>
      <span class="my-sp-value">${n(sets[key].length)}</span>
      <span class="my-sp-label">${escapeHtml(label)}</span>
    </button>`;
  return `
    <div class="stat-card my-species">
      <div class="stat-card-head"><h3>${icon('binoculars')} המינים שלי${activeRegion() === 'tz' ? ' · טנזניה' : ''}</h3></div>
      <button type="button" class="my-sp-main" data-sp-set="seen">
        <span class="my-sp-main-text"><b>${n(sets.seen.length)}</b> מינים נצפו <span class="my-sp-of">מתוך ${n(sets.all.length)} ברשימה</span></span>
        <span class="my-sp-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></span>
        <span class="my-sp-pct">${pct}% מהרשימה</span>
      </button>
      <div class="my-sp-tiles">
        ${tile('all', 'מינים ברשימה', 'list')}
        ${tile('target', 'מיני מטרה', 'target')}
        ${tile('lifers', 'לייפרים', 'star')}
        ${activeRegion() === 'tz' ? '' : tile('foreign', 'לא מהארץ', 'globe')}
      </div>
    </div>`;
}

const SPECIES_SET_LABELS: Record<SpeciesSetKey, string> = {
  all: 'כל המינים', seen: 'מינים שנצפו', target: 'מיני מטרה', lifers: 'לייפרים', foreign: 'מינים שנצפו רק בחו״ל',
};

function openSpeciesSet(key: SpeciesSetKey): void {
  if (key === 'all') { navigate('species'); return; }
  if (key === 'foreign') { openForeignSpecies(); return; }
  navigate('species', { speciesFilter: { label: SPECIES_SET_LABELS[key], names: speciesSets()[key] } });
}

/** "לא מהארץ" — each species with the places that count it as abroad, so a
 * wrongly-placed observation (or a saved place with wrong coordinates) is
 * easy to spot, plus a button through to the species list as before. */
function openForeignSpecies(): void {
  const names = speciesSets().foreign;
  const places = new Map<string, Set<string>>();
  for (const o of allObservations) {
    if (whereObserved(o) !== 'abroad') continue;
    for (const name of speciesNames(o)) {
      if (!names.includes(name)) continue;
      const own = o.lat != null && o.lng != null && (o.lat !== 0 || o.lng !== 0);
      const p = own ? { lat: o.lat!, lng: o.lng! } : locationPoints.get(o.locationName)!;
      const label = `${o.locationName.trim() || 'ללא שם מקום'} (${p.lat.toFixed(3)}, ${p.lng.toFixed(3)})`;
      if (!places.has(name)) places.set(name, new Set());
      places.get(name)!.add(label);
    }
  }
  const box = document.createElement('div');
  box.className = 'foreign-dialog';
  box.innerHTML = `
    <h3>${icon('globe')} ${SPECIES_SET_LABELS.foreign} (${names.length})</h3>
    <p class="hint">ליד כל מין: המקום שבגללו הוא נספר כתצפית בחו״ל. אם מקום מופיע כאן בטעות, כנראה שהקואורדינטות שלו שגויות — אפשר לתקן אותן בהגדרות ← ניהול רשימות ← מיקומים, או בעריכת התצפית.</p>
    <div class="foreign-list">
      ${names.length ? names.sort((a, b) => a.localeCompare(b, 'he')).map((n) => `
        <div class="foreign-row"><strong>${escapeHtml(n)}</strong>
          <span>${[...(places.get(n) ?? [])].map((l) => `<span dir="auto">${escapeHtml(l)}</span>`).join(' · ')}</span></div>`).join('')
        : '<p class="hint">אין מינים שנצפו רק בחו״ל.</p>'}
    </div>
    <div class="modal-actions">
      <button type="button" class="btn btn-primary" id="fd-close">סגירה</button>
      ${names.length ? '<button type="button" class="btn" id="fd-open">פתיחה ברשימת המינים</button>' : ''}
    </div>`;
  const close = showModal(box);
  qs(box, '#fd-close').addEventListener('click', close);
  box.querySelector('#fd-open')?.addEventListener('click', () => {
    close();
    navigate('species', { speciesFilter: { label: SPECIES_SET_LABELS.foreign, names } });
  });
}

/* ---------- stats dashboard (moved from the old stats tab) ---------- */

/** The stats section as separate dashboard widgets (see lib/dashboard-layout.ts). */
function statsWidgets(observations: Observation[]): DashWidget[] {
  if (!observations.length) {
    return [{ id: 'tiles', title: 'סיכום', defaultSpan: 12, html: '<p style="color:var(--ink-soft)">אין תצפיות בטווח שנבחר.</p>' }];
  }

  const speciesCounts = new Map<string, number>();
  const locationCounts = new Map<string, number>();
  const tagCounts = new Map<string, number>();
  const yearCounts = new Map<string, number>();
  let minDate = observations[0]!.dateTime;
  let maxDate = observations[0]!.dateTime;

  for (const o of observations) {
    if (o.dateTime < minDate) minDate = o.dateTime;
    if (o.dateTime > maxDate) maxDate = o.dateTime;

    for (const name of new Set(speciesNames(o))) speciesCounts.set(name, (speciesCounts.get(name) || 0) + 1);

    const loc = o.locationName.trim();
    if (loc) locationCounts.set(loc, (locationCounts.get(loc) || 0) + 1);
    for (const tag of new Set(o.tags)) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);

    const year = new Date(o.dateTime).getFullYear();
    if (!isNaN(year)) yearCounts.set(String(year), (yearCounts.get(String(year)) || 0) + 1);
  }
  const tiles: { label: string; value: number; tile?: 'species' | 'location' | 'observations' | 'tag' }[] = [
    { label: 'תצפיות', value: observations.length, tile: 'observations' },
    { label: 'מינים', value: speciesCounts.size, tile: 'species' },
    { label: 'מיקומים', value: locationCounts.size, tile: 'location' },
    { label: 'תגיות', value: tagCounts.size, tile: 'tag' },
  ];

  const tileHtml = (t: (typeof tiles)[number]): string => {
    const inner = `
      <span class="stat-tile-value">${t.value.toLocaleString('he-IL')}</span>
      <span class="stat-tile-label">${escapeHtml(t.label)}</span>`;
    return t.tile
      ? `<button type="button" class="stat-tile stat-tile-link" data-tile="${t.tile}">${inner}</button>`
      : `<div class="stat-tile">${inner}</div>`;
  };

  const tilesHtml = `
    <div class="stat-tiles">
      ${tiles.map(tileHtml).join('')}
    </div>
    <p class="stat-range">מהתצפית הראשונה (${fmtDateTime(minDate)}) ועד האחרונה (${fmtDateTime(maxDate)})</p>`;

  const years = [...yearCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const yearChart = yearMode === 'bar' ? yearChartBar(years) : yearChartLine(years);

  const topSpecies = [...speciesCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const speciesChart = breakdownChart('species', 'המינים הנפוצים ביותר', topSpecies, 'תצפיות');

  const topLocations = [...locationCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const locationsChart = breakdownChart('location', 'מיקומים מובילים', topLocations, 'תצפיות');

  const tags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]);
  const tagsChart = breakdownChart('tag', 'פילוח לפי תגית', tags, 'תצפיות');

  return [
    { id: 'tiles', title: 'סיכום', defaultSpan: 12, html: tilesHtml },
    { id: 'year', title: 'תצפיות לפי שנה', defaultSpan: 12, html: yearChart },
    { id: 'goals', title: 'יעדי צפרות', defaultSpan: 12, html: goalsHtml() },
    { id: 'species', title: 'המינים הנפוצים ביותר', defaultSpan: 6, html: speciesChart },
    { id: 'family', title: 'פילוח לפי משפחה', defaultSpan: 6, html: familyChartHtml(observations) },
    { id: 'locations', title: 'מיקומים מובילים', defaultSpan: 6, html: locationsChart },
    { id: 'tags', title: 'פילוח לפי תגית', defaultSpan: 6, html: tagsChart },
  ];
}

function yearCardHead(title: string): string {
  return `
    <div class="stat-card-head">
      <h3>${escapeHtml(title)}</h3>
      <button type="button" class="btn btn-icon" data-toggle="year" title="החלפת סוג גרף" aria-label="החלפת סוג גרף">
        ${yearMode === 'bar' ? icon('lineChart') : icon('chart')}
      </button>
    </div>`;
}

function yearChartBar(rows: [string, number][]): string {
  if (!rows.length) return '';
  const max = Math.max(...rows.map(([, n]) => n));
  return `
    <div class="stat-card">
      ${yearCardHead('תצפיות לפי שנה')}
      <div class="stat-year-chart">
        ${rows.map(([label, n], i) => `
          <button type="button" class="stat-year-col" data-drill="year" data-value="${escapeHtml(label)}">
            <span class="stat-year-value">${n}</span>
            <div class="stat-year-bar" style="height:${max ? Math.max(4, (n / max) * 100) : 0}%;background:${colorFor(i)}"></div>
            <span class="stat-year-label">${escapeHtml(label)}</span>
          </button>`).join('')}
      </div>
    </div>`;
}

function yearChartLine(rows: [string, number][]): string {
  if (!rows.length) return '';
  const max = Math.max(...rows.map(([, n]) => n));
  const W = 300, H = 130, padX = 20, padTop = 26, padBottom = 22;
  const innerH = H - padTop - padBottom;
  const stepX = rows.length > 1 ? (W - padX * 2) / (rows.length - 1) : 0;
  const points = rows.map(([label, n], i) => ({
    x: padX + i * stepX,
    y: padTop + innerH - (max ? (n / max) * innerH : 0),
    label, n,
  }));
  const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  return `
    <div class="stat-card">
      ${yearCardHead('תצפיות לפי שנה')}
      <svg viewBox="0 0 ${W} ${H}" class="stat-line-chart" preserveAspectRatio="none">
        <path d="${pathD}" fill="none" stroke="var(--accent-700)" stroke-width="2" vector-effect="non-scaling-stroke"/>
        ${points.map((p) => `
          <text x="${p.x}" y="${p.y - 8}" text-anchor="middle" class="stat-line-value">${p.n}</text>
          <circle class="stat-line-dot" data-drill="year" data-value="${escapeHtml(p.label)}" cx="${p.x}" cy="${p.y}" r="9"/>
          <text x="${p.x}" y="${H - 6}" text-anchor="middle" class="stat-line-label">${escapeHtml(p.label)}</text>`).join('')}
      </svg>
    </div>`;
}

/* ---------- birding goals ---------- */

/** Persisted per-device via the settings store (key 'birdingGoals') — the
 * annual target and how the monthly breakdown is derived, both editable via
 * the "עריכת יעדים" modal below. 'auto' keeps deriving the monthly shape
 * from the busiest historical year (so pacing feedback matches this
 * birder's own seasonal pattern); 'manual' uses month-by-month numbers the
 * user typed in themselves. */
interface GoalsSettings {
  annual: number;
  monthlyMode: 'auto' | 'manual';
  /** Only present (and used) when monthlyMode === 'manual'; index 0=Jan..11=Dec. */
  monthly?: number[];
}
const DEFAULT_GOALS_SETTINGS: GoalsSettings = { annual: 200, monthlyMode: 'auto' };
let goalsSettings: GoalsSettings = DEFAULT_GOALS_SETTINGS;

/** Fixed pass/fail semantics for goal charts — deliberately not the
 * qualitative PALETTE, so "met" always reads as green and "missed" as red
 * regardless of which month/slice it is. */
const GOAL_COLORS = { met: '#2f9e44', missed: '#e03131', upcoming: '#ced4da' } as const;

let goalsViewMode: 'yearly' | 'monthly' = 'yearly';

interface GoalsData {
  annualGoal: number;
  isManual: boolean;
  busiestYear: number;
  busiestYearTotal: number;
  /** The monthly targets actually in effect — either the busiest year's own
   * observation counts (auto mode) or the user's own manually-entered
   * numbers (manual mode). Index 0=Jan..11=Dec. */
  monthlyGoals: number[];
  currentYear: number;
  currentYearTotal: number;
  currentYearMonthly: number[];
  /** Index (0=Jan..11=Dec) of the current calendar month — months after this
   * one haven't happened yet this year and can't be scored met/missed. */
  currentMonth: number;
}

function computeGoals(): GoalsData | null {
  const yearCounts = new Map<number, number>();
  for (const o of allObservations) {
    const y = new Date(o.dateTime).getFullYear();
    if (!isNaN(y)) yearCounts.set(y, (yearCounts.get(y) || 0) + 1);
  }
  if (!yearCounts.size) return null;

  let busiestYear = 0;
  let busiestYearTotal = -1;
  for (const [y, n] of yearCounts) {
    if (n > busiestYearTotal) { busiestYear = y; busiestYearTotal = n; }
  }

  const historicalMonthly = new Array(12).fill(0) as number[];
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentYearMonthly = new Array(12).fill(0) as number[];
  let currentYearTotal = 0;
  for (const o of allObservations) {
    const d = new Date(o.dateTime);
    if (d.getFullYear() === busiestYear) historicalMonthly[d.getMonth()]!++;
    if (d.getFullYear() === currentYear) { currentYearMonthly[d.getMonth()]!++; currentYearTotal++; }
  }

  const isManual = goalsSettings.monthlyMode === 'manual' && !!goalsSettings.monthly;
  const monthlyGoals = isManual ? goalsSettings.monthly! : historicalMonthly;

  return {
    annualGoal: goalsSettings.annual, isManual,
    busiestYear, busiestYearTotal, monthlyGoals, currentYear, currentYearTotal, currentYearMonthly,
    currentMonth: now.getMonth(),
  };
}

/** Per-month pass/fail against that month's historical-pace goal — months
 * that haven't happened yet this year, or that never had a target in the
 * reference year, are neither met nor missed. */
function monthStatus(g: GoalsData, i: number): 'met' | 'missed' | 'upcoming' {
  if (i > g.currentMonth) return 'upcoming';
  const goal = g.monthlyGoals[i]!;
  if (goal === 0) return 'upcoming';
  return g.currentYearMonthly[i]! >= goal ? 'met' : 'missed';
}

function goalsHtml(): string {
  const g = computeGoals();
  if (!g) return '';
  const total = g.monthlyGoals.reduce((a, b) => a + b, 0);
  const R = 15.9155;
  let running = 0;
  const segments = g.monthlyGoals.map((n, i) => {
    if (!n) return '';
    const pct = total ? (n / total) * 100 : 0;
    const offset = -running;
    running += pct;
    const status = monthStatus(g, i);
    return `<circle class="stat-donut-seg" cx="21" cy="21" r="${R}" fill="none" stroke="${GOAL_COLORS[status]}" stroke-width="7.5"
      stroke-dasharray="${pct.toFixed(2)} ${(100 - pct).toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"><title>${escapeHtml(MONTH_NAMES[i]!)}: יעד ${n}, בפועל ${g.currentYearMonthly[i]}</title></circle>`;
  }).join('');

  const legend = MONTH_NAMES.map((name, i) => {
    const goal = g.monthlyGoals[i]!;
    const actual = g.currentYearMonthly[i]!;
    const status = monthStatus(g, i);
    return `
      <div class="goal-legend-row goal-${status}">
        <span class="stat-donut-dot" style="background:${GOAL_COLORS[status]}"></span>
        <span class="goal-legend-label">${escapeHtml(name)}</span>
        <button type="button" class="goal-legend-value goal-legend-value-btn" dir="ltr" data-month="${i}" title="עריכת יעד ${escapeHtml(name)}">${actual} / ${goal}</button>
      </div>`;
  }).join('');

  const subtitle = g.isManual
    ? 'פילוח היעד החודשי הוגדר ידנית על ידכם'
    : `פילוח היעד החודשי מבוסס על השנה הפעילה ביותר שלכם — ${g.busiestYear} (${g.busiestYearTotal} תצפיות)`;

  return `
    <div class="stat-card">
      <div class="stat-card-head">
        <h3>${icon('target')} יעדי צפרות</h3>
        <button type="button" class="btn btn-icon" id="goals-edit-btn" title="עריכת יעדים" aria-label="עריכת יעדים">${icon('edit')}</button>
      </div>
      <p class="goal-sub">${escapeHtml(subtitle)}</p>
      <div class="stat-donut-wrap">
        <svg viewBox="0 0 42 42" class="stat-donut" role="img" aria-label="יעדי צפרות חודשיים">
          <g transform="rotate(-90 21 21)">
            <circle cx="21" cy="21" r="${R}" fill="none" stroke="var(--accent-50)" stroke-width="7.5"></circle>
            ${segments}
          </g>
          <text x="21" y="19.5" text-anchor="middle" font-size="7" font-weight="700" fill="var(--accent-900)">${g.annualGoal}</text>
          <text x="21" y="25" text-anchor="middle" font-size="3.4" fill="var(--ink-soft)">יעד שנתי</text>
        </svg>
        <div class="stat-donut-legend goal-legend">
          ${legend}
        </div>
      </div>
      <p class="goal-progress">התקדמות ${g.currentYear}: <span dir="ltr">${g.currentYearTotal} / ${g.annualGoal}</span> תצפיות</p>
      ${attainmentHtml(g)}
    </div>`;
}

/** "עריכת יעדים" modal — lets the user set their own annual target and
 * choose between the auto-derived monthly breakdown (busiest year's own
 * pace) or typing in each month's target themselves. Saved to the settings
 * store so it persists across sessions on this device. */
function openGoalsEditModal(g: GoalsData): void {
  const wrap = document.createElement('div');
  wrap.className = 'goals-edit-modal';
  const startingMonthly = g.isManual && goalsSettings.monthly ? goalsSettings.monthly : g.monthlyGoals;
  wrap.innerHTML = `
    <h3>${icon('target')} עריכת יעדי צפרות</h3>
    <div class="field">
      <label for="goal-annual">יעד שנתי (מספר תצפיות)</label>
      <input type="number" id="goal-annual" min="1" value="${goalsSettings.annual}">
    </div>
    <div class="field">
      <label>פילוח חודשי</label>
      <label class="filter-modal-check">
        <input type="radio" name="goal-monthly-mode" value="auto" ${goalsSettings.monthlyMode === 'auto' ? 'checked' : ''}>
        <span>אוטומטי — לפי השנה הפעילה ביותר שלכם (${g.busiestYear}, ${g.busiestYearTotal} תצפיות)</span>
      </label>
      <label class="filter-modal-check">
        <input type="radio" name="goal-monthly-mode" value="manual" ${goalsSettings.monthlyMode === 'manual' ? 'checked' : ''}>
        <span>ידני — קביעת יעד לכל חודש בעצמכם</span>
      </label>
    </div>
    <div class="goal-monthly-grid" id="goal-monthly-grid" ${goalsSettings.monthlyMode === 'manual' ? '' : 'hidden'}>
      ${MONTH_NAMES.map((name, i) => `
        <div class="field goal-monthly-field">
          <label for="goal-month-${i}">${name}</label>
          <input type="number" id="goal-month-${i}" min="0" class="goal-month-input" value="${startingMonthly[i] ?? 0}">
        </div>`).join('')}
    </div>
    <div class="modal-actions">
      <button type="button" class="btn btn-sm btn-primary" id="goal-save">שמירה</button>
      <button type="button" class="btn btn-sm" id="goal-cancel">ביטול</button>
    </div>`;
  const close = showModal(wrap);
  input(wrap, '#goal-annual').focus();

  const monthlyGrid = qs(wrap, '#goal-monthly-grid');
  const syncGridVisibility = (): void => {
    const mode = wrap.querySelector<HTMLInputElement>('input[name="goal-monthly-mode"]:checked')!.value;
    monthlyGrid.hidden = mode !== 'manual';
  };
  wrap.querySelectorAll<HTMLInputElement>('input[name="goal-monthly-mode"]').forEach((radio) => {
    radio.addEventListener('change', syncGridVisibility);
  });

  wrap.querySelector('#goal-cancel')?.addEventListener('click', () => close());
  wrap.querySelector('#goal-save')?.addEventListener('click', () => {
    const annual = Math.max(1, parseInt(input(wrap, '#goal-annual').value, 10) || 1);
    const mode = wrap.querySelector<HTMLInputElement>('input[name="goal-monthly-mode"]:checked')!.value as 'auto' | 'manual';
    const monthly = mode === 'manual'
      ? Array.from({ length: 12 }, (_, i) => Math.max(0, parseInt(input(wrap, `#goal-month-${i}`).value, 10) || 0))
      : undefined;
    void (async () => {
      goalsSettings = { annual, monthlyMode: mode, ...(monthly ? { monthly } : {}) };
      await setSetting('birdingGoals', goalsSettings);
      close();
      render();
      toast('היעדים עודכנו ✓');
    })();
  });
}

/** Swaps one month's legend row from its plain "actual / goal" button into
 * an inline number input, so a single month's target can be tweaked without
 * opening the full "עריכת יעדים" modal — the quick path for "just fix
 * September's number", not a full re-plan of the year. */
function startEditMonthGoal(btn: HTMLElement): void {
  const month = Number(btn.dataset.month);
  const g = computeGoals();
  if (!g) return;
  const currentGoal = g.monthlyGoals[month] ?? 0;

  const inputEl = document.createElement('input');
  inputEl.type = 'number';
  inputEl.min = '0';
  inputEl.className = 'goal-legend-inline-input';
  inputEl.value = String(currentGoal);
  inputEl.dir = 'ltr';
  btn.replaceWith(inputEl);
  inputEl.focus();
  inputEl.select();

  let settled = false;
  const commit = (): void => {
    if (settled) return;
    settled = true;
    const newGoal = Math.max(0, parseInt(inputEl.value, 10) || 0);
    if (newGoal === currentGoal) { render(); return; }
    void saveMonthGoal(month, newGoal);
  };
  inputEl.addEventListener('blur', commit);
  inputEl.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); inputEl.blur(); }
    else if (ev.key === 'Escape') { settled = true; render(); }
  });
}

/** Persists a single month's edited target — switches to manual monthly
 * mode if this device was still on auto-derived goals, seeding every other
 * month from whatever was in effect so only the edited one actually changes. */
async function saveMonthGoal(month: number, newGoal: number): Promise<void> {
  const g = computeGoals();
  if (!g) return;
  const monthly = [...g.monthlyGoals];
  monthly[month] = newGoal;
  goalsSettings = { ...goalsSettings, monthlyMode: 'manual', monthly };
  await setSetting('birdingGoals', goalsSettings);
  render();
  toast('היעד עודכן ✓');
}

/** Small secondary donut: how many (elapsed) months hit their monthly goal
 * vs missed it. Toggles between a whole-year tally and a close-up of just
 * the current month's own progress. */
function attainmentHtml(g: GoalsData): string {
  const R = 12;
  const toggleBtn = `<button type="button" class="btn btn-icon" data-toggle="goalsView" title="החלפת תצוגה שנתית/חודשית" aria-label="החלפת תצוגה שנתית/חודשית">${icon('calendar')}</button>`;

  if (goalsViewMode === 'monthly') {
    const i = g.currentMonth;
    const goal = g.monthlyGoals[i]!;
    const actual = g.currentYearMonthly[i]!;
    if (!goal) {
      return `
        <div class="stat-card goal-attainment-card">
          <div class="stat-card-head"><h4>עמידה ביעד — ${escapeHtml(MONTH_NAMES[i]!)}</h4>${toggleBtn}</div>
          <p class="goal-sub">לחודש זה אין יעד (לא נצפו תצפיות בחודש זה בשנה הפעילה ביותר).</p>
        </div>`;
    }
    const pct = Math.min(100, (actual / goal) * 100);
    const met = actual >= goal;
    const color = met ? GOAL_COLORS.met : GOAL_COLORS.missed;
    return `
      <div class="stat-card goal-attainment-card">
        <div class="stat-card-head"><h4>עמידה ביעד — ${escapeHtml(MONTH_NAMES[i]!)}</h4>${toggleBtn}</div>
        <div class="stat-donut-wrap">
          <svg viewBox="0 0 42 42" class="stat-donut stat-donut-sm" role="img" aria-label="עמידה ביעד החודש">
            <g transform="rotate(-90 21 21)">
              <circle cx="21" cy="21" r="${R}" fill="none" stroke="var(--accent-50)" stroke-width="6"></circle>
              <circle cx="21" cy="21" r="${R}" fill="none" stroke="${color}" stroke-width="6"
                stroke-dasharray="${pct.toFixed(2)} ${(100 - pct).toFixed(2)}"><title>${actual} / ${goal}</title></circle>
            </g>
            <text x="21" y="23" text-anchor="middle" direction="ltr" font-size="7" font-weight="700" fill="var(--accent-900)">${actual}/${goal}</text>
          </svg>
          <div class="stat-donut-legend">
            <div class="goal-legend-row goal-${met ? 'met' : 'missed'}">
              <span class="stat-donut-dot" style="background:${color}"></span>
              <span class="goal-legend-label">${met ? 'עומד ביעד החודש' : 'מתחת ליעד החודש'}</span>
              <span class="goal-legend-value" dir="ltr">${actual} / ${goal}</span>
            </div>
          </div>
        </div>
      </div>`;
  }

  const statuses = Array.from({ length: 12 }, (_, i) => monthStatus(g, i));
  const met = statuses.filter((s) => s === 'met').length;
  const missed = statuses.filter((s) => s === 'missed').length;
  const total = met + missed;
  if (!total) {
    return `
      <div class="stat-card goal-attainment-card">
        <div class="stat-card-head"><h4>עמידה ביעד חודשי</h4>${toggleBtn}</div>
        <p class="goal-sub">עדיין אין חודשים עם יעד להשוואה השנה.</p>
      </div>`;
  }
  const metPct = (met / total) * 100;
  const segMet = met ? `<circle cx="21" cy="21" r="${R}" fill="none" stroke="${GOAL_COLORS.met}" stroke-width="6"
    stroke-dasharray="${metPct.toFixed(2)} ${(100 - metPct).toFixed(2)}"><title>עמדו ביעד: ${met}</title></circle>` : '';
  const segMissed = missed ? `<circle cx="21" cy="21" r="${R}" fill="none" stroke="${GOAL_COLORS.missed}" stroke-width="6"
    stroke-dasharray="${(100 - metPct).toFixed(2)} ${metPct.toFixed(2)}" stroke-dashoffset="${(-metPct).toFixed(2)}"><title>לא עמדו ביעד: ${missed}</title></circle>` : '';

  return `
    <div class="stat-card goal-attainment-card">
      <div class="stat-card-head"><h4>עמידה ביעד חודשי</h4>${toggleBtn}</div>
      <div class="stat-donut-wrap">
        <svg viewBox="0 0 42 42" class="stat-donut stat-donut-sm" role="img" aria-label="עמידה ביעד חודשי לאורך השנה">
          <g transform="rotate(-90 21 21)">
            <circle cx="21" cy="21" r="${R}" fill="none" stroke="var(--accent-50)" stroke-width="6"></circle>
            ${segMet}${segMissed}
          </g>
          <text x="21" y="23" text-anchor="middle" direction="ltr" font-size="7" font-weight="700" fill="var(--accent-900)">${met}/${total}</text>
        </svg>
        <div class="stat-donut-legend">
          <div class="goal-legend-row goal-met">
            <span class="stat-donut-dot" style="background:${GOAL_COLORS.met}"></span>
            <span class="goal-legend-label">עמדו ביעד</span>
            <span class="goal-legend-value">${met}</span>
          </div>
          <div class="goal-legend-row goal-missed">
            <span class="stat-donut-dot" style="background:${GOAL_COLORS.missed}"></span>
            <span class="goal-legend-label">לא עמדו ביעד</span>
            <span class="goal-legend-value">${missed}</span>
          </div>
        </div>
      </div>
    </div>`;
}

/** Species breakdown by taxonomic family (from the field-guide data bundled
 * with the app) — clicking a slice opens the species tab, which already
 * groups by family by default. */
function familyChartHtml(observations: Observation[]): string {
  const familyCounts = new Map<string, number>();
  for (const o of observations) {
    for (const name of new Set(speciesNames(o))) {
      const family = getSpeciesDetail(name).family || '(ללא משפחה)';
      familyCounts.set(family, (familyCounts.get(family) || 0) + 1);
    }
  }
  const rows = [...familyCounts.entries()].sort((a, b) => b[1] - a[1]);
  if (!rows.length) return '';

  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  const R = 15.9155;
  let running = 0;
  const segments = rows.map(([label, n], i) => {
    const pct = total ? (n / total) * 100 : 0;
    const offset = -running;
    running += pct;
    return `<circle class="stat-donut-seg" data-drill="family" data-value="${escapeHtml(label)}"
      cx="21" cy="21" r="${R}" fill="none" stroke="${colorFor(i)}" stroke-width="7.5"
      stroke-dasharray="${pct.toFixed(2)} ${(100 - pct).toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"><title>${escapeHtml(label)}: ${n}</title></circle>`;
  }).join('');

  return `
    <div class="stat-card">
      <div class="stat-card-head"><h3>${icon('bird')} פילוח לפי משפחות</h3></div>
      <div class="stat-donut-wrap">
        <svg viewBox="0 0 42 42" class="stat-donut" role="img" aria-label="פילוח מינים לפי משפחה">
          <g transform="rotate(-90 21 21)">
            <circle cx="21" cy="21" r="${R}" fill="none" stroke="var(--accent-50)" stroke-width="7.5"></circle>
            ${segments}
          </g>
        </svg>
        <div class="stat-donut-legend">
          ${rows.map(([label, n], i) => `
            <button type="button" class="stat-donut-legend-row" data-drill="family" data-value="${escapeHtml(label)}">
              <span class="stat-donut-dot" style="background:${colorFor(i)}"></span>
              <span class="stat-donut-legend-label">${escapeHtml(label)}</span>
              <span class="stat-donut-legend-value">${n.toLocaleString('he-IL')} תצפיות</span>
            </button>`).join('')}
        </div>
      </div>
    </div>`;
}

const TITLES: Record<BreakdownKind, string> = { species: 'מין', location: 'מיקום', tag: 'תגית' };

function breakdownChart(kind: BreakdownKind, title: string, rows: [string, number][], unit: string): string {
  if (!rows.length) return '';
  const head = `
    <div class="stat-card-head">
      <h3>${escapeHtml(title)}</h3>
      <button type="button" class="btn btn-icon" data-toggle="${kind}" title="החלפת סוג גרף" aria-label="החלפת סוג גרף">
        ${chartMode[kind] === 'bar' ? icon('pieChart') : icon('chart')}
      </button>
    </div>`;
  const body = chartMode[kind] === 'bar' ? barList(kind, rows, unit) : donut(kind, rows, unit);
  return `<div class="stat-card">${head}${body}</div>`;
}

function barList(kind: BreakdownKind, rows: [string, number][], unit: string): string {
  const max = Math.max(...rows.map(([, n]) => n));
  return `
    <div class="stat-bar-list">
      ${rows.map(([label, n], i) => `
        <button type="button" class="stat-bar-row" data-drill="${kind}" data-value="${escapeHtml(label)}" title="${escapeHtml(TITLES[kind])}: ${escapeHtml(label)}">
          <span class="stat-bar-label">${escapeHtml(label)}</span>
          <div class="stat-bar-track"><div class="stat-bar-fill" style="width:${max ? (n / max) * 100 : 0}%;background:${colorFor(i)}"></div></div>
          <span class="stat-bar-value">${n.toLocaleString('he-IL')} ${escapeHtml(unit)}</span>
        </button>`).join('')}
    </div>`;
}

function donut(kind: BreakdownKind, rows: [string, number][], unit: string): string {
  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  const R = 15.9155;
  let running = 0;
  const segments = rows.map(([label, n], i) => {
    const pct = total ? (n / total) * 100 : 0;
    const offset = -running;
    running += pct;
    return `<circle class="stat-donut-seg" data-drill="${kind}" data-value="${escapeHtml(label)}"
      cx="21" cy="21" r="${R}" fill="none" stroke="${colorFor(i)}" stroke-width="7.5"
      stroke-dasharray="${pct.toFixed(2)} ${(100 - pct).toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"><title>${escapeHtml(label)}: ${n}</title></circle>`;
  }).join('');

  return `
    <div class="stat-donut-wrap">
      <svg viewBox="0 0 42 42" class="stat-donut" role="img" aria-label="${escapeHtml(TITLES[kind])}">
        <g transform="rotate(-90 21 21)">
          <circle cx="21" cy="21" r="${R}" fill="none" stroke="var(--accent-50)" stroke-width="7.5"></circle>
          ${segments}
        </g>
      </svg>
      <div class="stat-donut-legend">
        ${rows.map(([label, n], i) => `
          <button type="button" class="stat-donut-legend-row" data-drill="${kind}" data-value="${escapeHtml(label)}">
            <span class="stat-donut-dot" style="background:${colorFor(i)}"></span>
            <span class="stat-donut-legend-label">${escapeHtml(label)}</span>
            <span class="stat-donut-legend-value">${n.toLocaleString('he-IL')} ${escapeHtml(unit)}</span>
          </button>`).join('')}
      </div>
    </div>`;
}

/* ---------- render + events ---------- */

/** A recovery banner for observations that were being composed when the app
 * got interrupted (incoming call, switching away to write a message, a tab
 * switch, etc.) — mobile browsers can fully discard a backgrounded tab,
 * wiping all in-memory state; each draft was auto-saved to localStorage so
 * it survives that. Several can be open at once (e.g. two birds logged one
 * after another without saving the first), each listed and resumable on its
 * own. See lib/draft.ts and views/form.ts's draft auto-save. */
function draftBannerHtml(): string {
  const drafts = listDrafts();
  if (!drafts.length) return '';
  return drafts.map((draft) => {
    const time = new Date(draft.savedAt).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const speciesCount = draft.fields.entries.filter((e) => e.species).length;
    const trackNote = draft.track && draft.track.points.length >= 2 ? ` · מסלול GPS (${draft.track.points.length} נקודות)` : '';
    const title = draft.editId ? 'עריכת תצפית פתוחה שלא נשמרה' : 'תצפית פתוחה שלא נשמרה';
    return `
      <div class="draft-banner">
        <div class="draft-banner-text">
          <b>${icon('alert')} ${title}</b>
          <span>מ-${escapeHtml(time)}${speciesCount ? ` · ${speciesCount} מינים` : ''}${trackNote}</span>
        </div>
        <div class="draft-banner-actions">
          <button type="button" class="btn btn-sm btn-primary" data-draft-action="resume" data-draft-id="${escapeHtml(draft.id)}" data-draft-edit-id="${draft.editId ? escapeHtml(draft.editId) : ''}">המשך</button>
          <button type="button" class="btn btn-sm" data-draft-action="discard" data-draft-id="${escapeHtml(draft.id)}">מחק</button>
        </div>
      </div>`;
  }).join('');
}

/** The home screen shows only what's needed day to day; every chart and
 * breakdown is one tap away, in "סטטיסטיקה מלאה" (the old dashboard). */
let showFullStats = false;

/** Three numbers that matter: species this year, species seen in all, observations this month. */
function essentialsKpisHtml(): string {
  const obs = regionObservations(allObservations);
  const now = new Date();
  const year = now.getFullYear(), month = now.getMonth();
  const inYear = obs.filter((o) => new Date(o.dateTime).getFullYear() === year);
  const inMonth = inYear.filter((o) => new Date(o.dateTime).getMonth() === month);
  const yearSpecies = new Set(inYear.flatMap((o) => speciesNames(o)));
  const seen = speciesSets().seen.length;
  const n = (v: number): string => v.toLocaleString('he-IL');
  const kpi = (key: string, value: number, label: string, ico: IconName, color: string): string => `
    <button type="button" class="home-kpi" data-home-kpi="${key}" style="--kpi:${color}">
      <span class="home-kpi-ico">${icon(ico)}</span><b>${n(value)}</b><span>${label}</span></button>`;
  return `<div class="home-kpis">
    ${kpi('year', yearSpecies.size, `מינים ב-${year}`, 'calendar', '#E69526')}
    ${kpi('seen', seen, 'מינים שראיתי', 'binoculars', '#2E8C6E')}
    ${kpi('month', inMonth.length, `תצפיות ב${MONTH_NAMES[month]}`, 'journal', '#5B8DB8')}
  </div>`;
}

/** Brand-friendly, clearly distinct segment colors for the home donut. */
const DONUT_COLORS = ['#E69526', '#2E8C6E', '#5B8DB8', '#C4572C', '#8A6FB0', '#B9A04A', '#6C927A', '#D4708F'];

/* ---------- the home donut, with a choice of what it shows ---------- */

type DonutSource = 'species' | 'groups' | 'places' | 'tags' | 'seasons';
const DONUT_SOURCES: { id: DonutSource; label: string; title: string; unit: string }[] = [
  { id: 'species', label: 'ציפורים', title: 'הציפורים שראיתי הכי הרבה', unit: 'תצפיות' },
  { id: 'groups', label: 'קבוצות', title: 'המינים שלי לפי קבוצה', unit: 'מינים' },
  { id: 'places', label: 'מקומות', title: 'התצפיות לפי מקום', unit: 'תצפיות' },
  { id: 'tags', label: 'תגיות', title: 'התצפיות לפי תגית', unit: 'תצפיות' },
  { id: 'seasons', label: 'עונות', title: 'התצפיות לפי עונה', unit: 'תצפיות' },
];
const SEASON_COLORS: Record<string, string> = { 'חורף': '#5B8DB8', 'אביב': '#2E8C6E', 'קיץ': '#E69526', 'סתיו': '#C4572C' };
let donutSource: DonutSource = (() => {
  try { const v = localStorage.getItem('birds-home-donut') as DonutSource | null; return DONUT_SOURCES.some((d) => d.id === v) ? v! : 'species'; } catch { return 'species'; }
})();

interface DonutRow { label: string; count: number; color: string; open: () => void }

/** At most `max` slices: the biggest, then one "אחר" for the rest. */
function topRows(entries: [string, number][], max = 6): [string, number][] {
  const sorted = [...entries].sort((a, b) => b[1] - a[1]);
  if (sorted.length <= max) return sorted;
  const rest = sorted.slice(max - 1).reduce((n, [, c]) => n + c, 0);
  return [...sorted.slice(0, max - 1), ['אחר', rest]];
}

function donutRows(source: DonutSource): DonutRow[] {
  const obs = regionObservations(allObservations);
  const color = (i: number): string => DONUT_COLORS[i % DONUT_COLORS.length]!;
  if (source === 'species') {
    // each species by how many observations it's in — the birds themselves
    const counts = new Map<string, number>();
    for (const o of obs) for (const name of new Set(speciesNames(o))) counts.set(name, (counts.get(name) || 0) + 1);
    speciesCenter = counts.size;
    return topRows([...counts.entries()], 7).map(([label, count], i) => ({
      label, count, color: color(i),
      open: () => (label === 'אחר' ? navigate('species') : navigate('species', { species: label })),
    }));
  }
  if (source === 'groups') {
    const byGroup = new Map<string, string[]>();
    for (const name of speciesSets().seen) {
      const raw = generalGroupOf(getSpeciesDetail(name).family || '');
      const g = raw === NO_GROUP ? 'אחר' : raw;
      (byGroup.get(g) ?? byGroup.set(g, []).get(g)!).push(name);
    }
    const other = byGroup.get('אחר') ?? [];
    byGroup.delete('אחר');
    let rows = [...byGroup.entries()].sort((a, b) => b[1].length - a[1].length);
    const keep = other.length || rows.length > 6 ? 5 : 6;
    const rest = [...rows.slice(keep).flatMap(([, names]) => names), ...other];
    rows = rows.slice(0, keep);
    if (rest.length) rows.push(['אחר', rest]);
    return rows.map(([group, names], i) => ({ label: group, count: names.length, color: color(i), open: () => navigate('species', { speciesFilter: { label: group, names } }) }));
  }
  if (source === 'places' || source === 'tags') {
    const counts = new Map<string, number>();
    for (const o of obs) {
      const keys = source === 'places' ? [o.locationName.trim() || 'ללא מיקום'] : (o.tags.length ? o.tags : ['ללא תגית']);
      for (const k of keys) counts.set(k, (counts.get(k) || 0) + 1);
    }
    return topRows([...counts.entries()]).map(([label, count], i) => ({
      label, count, color: color(i),
      open: () => (label === 'אחר' ? navigate('cards') : navigate('cards', source === 'places' ? { filterLocation: label } : { filterTag: label })),
    }));
  }
  const seasons = ['חורף', 'אביב', 'קיץ', 'סתיו'];
  const counts = [0, 0, 0, 0];
  for (const o of obs) { const m = new Date(o.dateTime).getMonth(); counts[m === 11 || m < 2 ? 0 : m < 5 ? 1 : m < 8 ? 2 : 3]++; }
  return seasons.map((label, i) => ({ label, count: counts[i]!, color: SEASON_COLORS[label]!, open: () => navigate('cards') })).filter((r) => r.count > 0);
}

let donutOpeners: (() => void)[] = [];
/** In the birds view the middle shows how many species, not the sum of their observations. */
let speciesCenter = 0;

function donutCardHtml(): string {
  const meta = DONUT_SOURCES.find((d) => d.id === donutSource)!;
  const rows = donutRows(donutSource);
  donutOpeners = rows.map((r) => r.open);
  const total = rows.reduce((n, r) => n + r.count, 0);
  const center = donutSource === 'species' ? speciesCenter : total;
  const unit = donutSource === 'species' ? 'מינים' : meta.unit;
  const R = 74, C = 2 * Math.PI * R;
  let offset = 0;
  const arcs = rows.map((r) => {
    const len = total ? (r.count / total) * C : 0;
    const gap = rows.length > 1 ? Math.min(3, len / 3) : 0;
    const arc = `<circle cx="100" cy="100" r="${R}" fill="none" stroke="${r.color}" stroke-width="30"
      stroke-dasharray="${Math.max(0, len - gap)} ${C}" stroke-dashoffset="${-offset}" transform="rotate(-90 100 100)"/>`;
    offset += len;
    return arc;
  }).join('');
  const legend = rows.length ? rows.map((r, i) => `
    <button type="button" data-home-slice="${i}"><i style="background:${r.color}"></i>
      <span>${escapeHtml(r.label)}</span><b>${r.count.toLocaleString('he-IL')}</b></button>`).join('')
    : '<p class="hint" style="margin:0">אין עדיין נתונים להצגה.</p>';
  const tabs = DONUT_SOURCES.map((d) => `<button type="button" class="home-donut-tab${d.id === donutSource ? ' active' : ''}" data-donut-source="${d.id}" aria-pressed="${d.id === donutSource}">${d.label}</button>`).join('');
  return `<section class="home-section">
    <div class="home-section-head"><h3>${meta.title}</h3></div>
    <div class="home-chart-card">
      <div class="home-chart">
        <svg class="home-donut" viewBox="0 0 200 200" role="img" aria-label="${meta.title}">
          <circle cx="100" cy="100" r="${R}" fill="none" stroke="var(--line)" stroke-width="30"/>
          ${arcs}
          <text x="100" y="98" text-anchor="middle" font-size="34" font-weight="800">${center.toLocaleString('he-IL')}</text>
          <text x="100" y="124" text-anchor="middle" font-size="15" opacity=".7">${unit}</text>
        </svg>
        <div class="home-legend">${legend}</div>
      </div>
      <div class="home-donut-tabs" role="group" aria-label="מה הגרף מציג">${tabs}</div>
    </div></section>`;
}

/** The last three observations, with a way into the journal. */
function recentHtml(): string {
  const recent = [...allObservations].filter((o) => o.status !== 'active')
    .sort((a, b) => (a.dateTime < b.dateTime ? 1 : -1)).slice(0, 3);
  if (!recent.length) return `<div class="home-empty">${icon('binoculars')}<p>עוד אין תצפיות. לחצו על + כדי לרשום את הראשונה.</p></div>`;
  const rows = recent.map((o) => {
    const names = speciesNames(o);
    const when = new Date(o.dateTime).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', year: '2-digit' });
    return `<button type="button" class="home-recent-row" data-recent-id="${o.id}">
      <span class="home-recent-main"><b>${escapeHtml(o.locationName || 'ללא מיקום')}</b>
        <span>${escapeHtml(names.slice(0, 3).join(', '))}${names.length > 3 ? ` ועוד ${names.length - 3}` : ''}</span></span>
      <span class="home-recent-when">${when}</span></button>`;
  }).join('');
  return `<section class="home-section">
    <div class="home-section-head"><h3>תצפיות אחרונות</h3><button type="button" class="home-link" data-home-go="cards">ליומן ←</button></div>
    <div class="home-recent">${rows}</div></section>`;
}

/** With the Tanzania pack on, which list the numbers below count — always shown, with a switch. */
function regionBarHtml(): string {
  if (!isTanzaniaEnabled()) return '';
  const tz = activeRegion() === 'tz';
  return `<div class="home-region${tz ? ' tz' : ''}">
    <span>${tz ? 'מוצגים נתוני <b>טנזניה</b> בלבד' : 'מוצגים נתוני <b>ישראל</b>'}</span>
    <button type="button" class="btn btn-sm" data-home-region="${tz ? 'il' : 'tz'}">${tz ? 'מעבר לישראל' : 'מעבר לטנזניה'}</button>
  </div>`;
}

/** More than one observation open: each by name, so none is forgotten open. */
function otherOpenHtml(others: Observation[]): string {
  if (!others.length) return '';
  return `<div class="home-other-open">${icon('alert')} <b>פתוחות גם:</b>
    ${others.map((o) => `<button type="button" class="chip-btn" data-recent-id="${o.id}">${escapeHtml(o.locationName || 'ללא מקום')} · מ-${new Date(o.startTime || o.dateTime).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}</button>`).join('')}</div>`;
}

function renderEssentials(): void {
  const actives = allObservations.filter((o) => o.status === 'active' && !o.deleted)
    .sort((a, b) => ((a.startTime || a.dateTime) < (b.startTime || b.dateTime) ? 1 : -1));
  const active = actives[0];
  const otd = onThisDayHtml();
  qs(container, '#home-body').innerHTML = draftBannerHtml() + voiceAssistantBarHtml(active, true) + otherOpenHtml(actives.slice(1)) +
    regionBarHtml() + essentialsKpisHtml() + donutCardHtml() + recentHtml() +
    (otd ? `<section class="home-section">${otd}</section>` : '') +
    `<button type="button" class="btn btn-block home-stats-btn" data-home-go="stats">${icon('chart')} סטטיסטיקה מלאה</button>`;
  renderOnThisDayPhoto();
}

function render(): void {
  if (!showFullStats) { renderEssentials(); return; }
  const widgets: DashWidget[] = [
    { id: 'mySpecies', title: 'המינים שלי', defaultSpan: 12, html: mySpeciesHtml() },
    { id: 'birdOfDay', title: 'ציפור היום', defaultSpan: 6, html: birdOfDayHtml() },
    { id: 'onThisDay', title: 'בתאריך הזה', defaultSpan: 6, html: onThisDayHtml() },
    ...statsWidgets(filteredObservations()),
  ];
  qs(container, '#home-body').innerHTML = `<div class="home-stats-head"><button type="button" class="btn btn-sm" data-home-go="home">→ חזרה לבית</button><h3>סטטיסטיקה מלאה</h3></div>` + rangeBarHtml() +
    `<div class="dash-toolbar"><span class="hint">גררו את ⠿ כדי להזיז כרטיס, ואת הפינה התחתונה כדי לשנות רוחב וגובה (לחיצה כפולה על הפינה מחזירה לגובה התוכן).</span>
      <button type="button" class="btn btn-sm" id="dash-reset">איפוס סידור</button></div>` +
    dashGridHtml(widgets);
  wireDashGrid(container);
  renderBirdOfDayPhoto();
  renderOnThisDayPhoto();
}

function onClick(e: Event): void {
  const target = e.target as HTMLElement;

  if (target.closest('[data-voice-assistant]')) { openVoiceAssistant(); return; }

  const go = target.closest<HTMLElement>('[data-home-go]');
  if (go) {
    const where = go.dataset.homeGo!;
    if (where === 'stats' || where === 'home') { showFullStats = where === 'stats'; render(); window.scrollTo({ top: 0 }); document.getElementById('main')?.scrollTo({ top: 0 }); }
    else navigate(where);
    return;
  }
  const kpi = target.closest<HTMLElement>('[data-home-kpi]');
  if (kpi) {
    const k = kpi.dataset.homeKpi;
    const now = new Date();
    if (k === 'seen') openSpeciesSet('seen');
    else if (k === 'year') {
      const year = now.getFullYear();
      const names = [...new Set(regionObservations(allObservations).filter((o) => new Date(o.dateTime).getFullYear() === year).flatMap((o) => speciesNames(o)))];
      navigate('species', { speciesFilter: { label: `מינים ב-${year}`, names } });
    } else {
      const pad = (v: number): string => String(v).padStart(2, '0');
      const from = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      navigate('cards', { filterFrom: from, filterTo: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(last)}` });
    }
    return;
  }
  const regionBtn = target.closest<HTMLElement>('[data-home-region]');
  if (regionBtn) { void setActiveRegion(regionBtn.dataset.homeRegion as 'il' | 'tz'); return; } // the region event redraws
  const srcBtn = target.closest<HTMLElement>('[data-donut-source]');
  if (srcBtn) {
    donutSource = srcBtn.dataset.donutSource as DonutSource;
    try { localStorage.setItem('birds-home-donut', donutSource); } catch { /* storage blocked */ }
    render();
    return;
  }
  const slice = target.closest<HTMLElement>('[data-home-slice]');
  if (slice) { donutOpeners[Number(slice.dataset.homeSlice)]?.(); return; }
  const recentRow = target.closest<HTMLElement>('[data-recent-id]');
  if (recentRow) { navigate('detail', { viewId: recentRow.dataset.recentId! }); return; }
  if (target.closest('#dash-reset')) { void resetDashLayout().then(render); return; }

  if (target.closest('#goals-edit-btn')) {
    const g = computeGoals();
    if (g) openGoalsEditModal(g);
    return;
  }

  const monthValueBtn = target.closest<HTMLElement>('.goal-legend-value-btn');
  if (monthValueBtn) { startEditMonthGoal(monthValueBtn); return; }

  const draftAction = target.closest<HTMLElement>('[data-draft-action]');
  if (draftAction) {
    const draftId = draftAction.dataset.draftId!;
    if (draftAction.dataset.draftAction === 'resume') {
      const editId = draftAction.dataset.draftEditId;
      navigate('form', editId ? { editId, resumeDraft: true, resumeDraftId: draftId } : { resumeDraft: true, resumeDraftId: draftId });
    } else { clearDraft(draftId); render(); }
    return;
  }

  const bod = target.closest<HTMLElement>('#bod-card');
  if (bod) { navigate('species', { species: bod.dataset.name! }); return; }

  const otd = target.closest<HTMLElement>('#otd-card');
  if (otd) { navigate('detail', { viewId: otd.dataset.id! }); return; }

  const spSet = target.closest<HTMLElement>('[data-sp-set]');
  if (spSet) { openSpeciesSet(spSet.dataset.spSet as SpeciesSetKey); return; }

  const tile = target.closest<HTMLElement>('[data-tile]');
  if (tile) {
    const kind = tile.dataset.tile!;
    if (kind === 'species') navigate('species');
    else if (kind === 'location') navigate('map');
    else if (kind === 'observations') { const { from, to } = activeRangeAsDates(); navigate('cards', { filterFrom: from, filterTo: to }); }
    else if (kind === 'tag') navigate('cards', { groupBy: 'tag' });
    return;
  }

  const toggle = target.closest<HTMLElement>('[data-toggle]');
  if (toggle) {
    const kind = toggle.dataset.toggle as BreakdownKind | 'year' | 'goalsView';
    if (kind === 'year') yearMode = yearMode === 'bar' ? 'line' : 'bar';
    else if (kind === 'goalsView') goalsViewMode = goalsViewMode === 'yearly' ? 'monthly' : 'yearly';
    else chartMode[kind] = chartMode[kind] === 'bar' ? 'pie' : 'bar';
    render();
    return;
  }

  const drill = target.closest<HTMLElement>('[data-drill]');
  if (!drill) return;
  const kind = drill.dataset.drill!;
  const value = drill.dataset.value!;
  if (kind === 'species') navigate('cards', { filterSpecies: value });
  else if (kind === 'location') navigate('cards', { filterLocation: value });
  else if (kind === 'tag') navigate('cards', { filterTag: value });
  else if (kind === 'year') navigate('cards', { year: Number(value) });
  else if (kind === 'family') navigate('species');
}

function onChange(e: Event): void {
  const target = e.target as HTMLElement;
  if (target.id === 'home-range-mode') {
    rangeMode = (target as HTMLSelectElement).value as RangeMode;
    render();
    return;
  }
  if (target.id === 'home-range-year') {
    rangeYear = Number((target as HTMLSelectElement).value);
    render();
    return;
  }
  if (target.id === 'home-range-month') {
    rangeMonth = Number((target as HTMLSelectElement).value);
    render();
    return;
  }
  if (target.id === 'home-range-from' || target.id === 'home-range-to') {
    customFrom = (document.getElementById('home-range-from') as HTMLInputElement)?.value || '';
    customTo = (document.getElementById('home-range-to') as HTMLInputElement)?.value || '';
    render();
  }
}
