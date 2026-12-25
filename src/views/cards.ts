/* views/cards.ts — מסך יומן (ראשי): כרטיס לכל תצפית עם מיקום לחיץ (מפות),
 * רשימת מינים ממוספרת, הערה ותמונות לכל מין. לחיצה על כרטיס פותחת מסך צפייה
 * (View Mode) בלבד — העריכה עוברת דרך כפתור ייעודי שם. כולל קיבוץ/מיון לפי
 * תאריך, מיקום או תגית, וכפתור FAB להוספת תצפית. */

import { listObservations, deleteObservation } from '../db/repository';
import { renderObservationSummary } from '../lib/obs-card';
import { renderObservationTile } from '../lib/tile-card';
import { speciesNames, speciesLabel, totalQuantity, allImages } from '../lib/observation';
import { escapeHtml } from '../lib/markdown';
import { showModal, confirmDialog, toast, withBusyButton, fmtCoords, safeHttpUrl } from '../lib/ui';
import { tagBadgesHtml, wireTagBadges } from '../lib/tag-badge';
import { wrapSwipeActions } from '../lib/swipe-actions';
import { openBulkEditModal, applyBulkEdit, summarizeBulkEdit } from '../lib/bulk-edit';
import { exportObservationsExcel } from '../lib/export-excel';
import { exportObservationsPdf } from '../lib/pdf';
import { icon, geminiIcon } from '../lib/icons';
import { viewModeToggleHtml, wireViewModeToggle, syncViewModeToggle, type ViewDisplayMode } from '../lib/view-mode';
import { toolsToggleHtml, wireToolsToggle, markToolsFiltered } from '../lib/view-tools';
import { openVoiceAssistant, voiceAssistantBarHtml } from '../lib/voice-assistant-modal';
import { draftBannersHtml, handleDraftBannerClick } from '../lib/draft-banners';
import { qs, input, select } from '../lib/dom';
import { navigate } from '../main';
import * as calendarPanel from './calendar';
import type { Observation } from '../types';
import type { ViewParams } from './view';

type GroupMode = 'none' | 'day' | 'month' | 'location' | 'tag';
type SortDir = 'desc' | 'asc';

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE = 10;

let container: HTMLElement;
let observations: Observation[] = [];
let groupBy: GroupMode = 'none';
let sortDir: SortDir = 'desc';
let query = '';
let displayMode: ViewDisplayMode = 'list';
let collapsedGroups = new Set<string>();
let selectedTags = new Set<string>();
let selectedLocations = new Set<string>();
let selectedSpecies = new Set<string>();
let starredOnly = false;
/** Drill-down from the home screen's "מעקבים פעילים" widget — restricts the
 * journal to observations linked to exactly one series. */
let filterSeriesId = '';
/** Date-range drill-down from the home screen's "תצפיות" stats tile (YYYY-MM-DD, inclusive; '' = unbounded). */
let filterFrom = '';
let filterTo = '';
/** Long-press-activated multi-select mode (list display only) — lets the
 * journal reach the same bulk-edit / bulk-export the table view used to
 * offer, now that the table is no longer directly reachable from the menu. */
let selectionMode = false;
let selectedIds = new Set<string>();
/** Calendar-as-display-mode: folded into the journal (instead of its own tab)
 * to keep the tab bar from getting crowded — toggled independently of
 * `displayMode` since it replaces the whole toolbar/feed with calendar.ts's
 * own UI rather than just changing how the observation list renders. */
let calendarMode = false;
let calendarMounted = false;
let pendingCalendarYear: number | undefined;

export function init(el: HTMLElement): void {
  container = el;
  container.innerHTML = `
    <h2>יומן תצפית</h2>
    <div class="filter-bar">
      <div class="filter-bar-list-controls" id="j-list-controls">
        <input type="search" id="j-q" class="filter-search" placeholder="חיפוש (מין, מיקום, תגית, הערות)...">
        ${toolsToggleHtml('j-tools-btn')}
        <select id="j-group" class="filter-sel view-tool">
          <option value="none">ללא קיבוץ</option>
          <option value="day">קיבוץ לפי יום</option>
          <option value="month">קיבוץ לפי חודש</option>
          <option value="location">קיבוץ לפי מיקום</option>
          <option value="tag">קיבוץ לפי תגית</option>
        </select>
        <button type="button" class="btn btn-icon j-filter-btn view-tool" id="j-filter-btn" title="סינון מתקדם" aria-label="סינון מתקדם">
          ${icon('filter')}<span class="filter-badge" id="j-filter-badge" hidden></span>
        </button>
        <button type="button" class="btn btn-icon j-starred-btn view-tool" id="j-starred-btn" title="הצגת מועדפים בלבד" aria-label="הצגת מועדפים בלבד">${icon('star')}</button>
        <button type="button" class="btn btn-icon view-tool" id="j-sort-btn" title="היפוך סדר כרונולוגי" aria-label="היפוך סדר כרונולוגי">${icon('sortArrows')}</button>
        <button type="button" class="btn btn-icon view-tool" id="j-expand-all" title="פתיחת כל הקבוצות" aria-label="פתיחת כל הקבוצות">${icon('chevronsDown')}</button>
        <button type="button" class="btn btn-icon view-tool" id="j-collapse-all" title="סגירת כל הקבוצות" aria-label="סגירת כל הקבוצות">${icon('chevronsUp')}</button>
        <span class="view-tool">${viewModeToggleHtml('j-view-mode', { includeTable: true })}</span>
      </div>
      <button type="button" class="btn btn-icon" id="j-calendar-toggle" title="תצוגת לוח שנה" aria-label="תצוגת לוח שנה">${icon('calendar')}</button>
      <button type="button" class="btn btn-icon view-tool" id="j-series-btn" title="ספריית מעקבים" aria-label="ספריית מעקבים">${icon('target')}</button>
      <button type="button" class="btn btn-icon view-tool" data-voice-assistant title="עוזר קולי" aria-label="עוזר קולי">${geminiIcon()}</button>
    </div>
    <div id="j-drafts"></div>
    <div id="j-va-bar"></div>
    <div class="bulk-toolbar" id="j-bulk-toolbar" hidden>
      <span id="j-bulk-count"></span>
      <button type="button" class="btn btn-sm btn-primary" id="j-bulk-edit">${icon('edit')} עריכה מרוכזת</button>
      <div class="export-wrap">
        <button type="button" class="btn btn-sm" id="j-bulk-export-btn">${icon('download')} ייצוא ▾</button>
        <div class="export-menu" id="j-bulk-export-menu" hidden>
          <button type="button" data-fmt="excel">${icon('grid')} Excel (CSV)</button>
          <button type="button" data-fmt="pdf">${icon('document')} PDF</button>
        </div>
      </div>
      <span class="spacer"></span>
      <button type="button" class="btn btn-sm" id="j-bulk-cancel">ביטול</button>
    </div>
    <div id="cards-feed-wrap"></div>
    <div id="j-calendar-panel" hidden></div>
  `;
  wireViewModeToggle(container, 'j-view-mode', (mode) => { displayMode = mode; render(); });
  wireToolsToggle(container, 'j-tools-btn');
  qs(container, '#j-calendar-toggle').addEventListener('click', () => { calendarMode = !calendarMode; render(); });
  qs(container, '#j-series-btn').addEventListener('click', () => navigate('series'));
  container.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-voice-assistant]')) openVoiceAssistant(); });
  container.addEventListener('click', (e) => { handleDraftBannerClick(e.target as HTMLElement, render); });
  window.addEventListener('birds:drafts-changed', () => { if (container.offsetParent) render(); });
  input(container, '#j-q').addEventListener('input', (e) => { query = (e.target as HTMLInputElement).value; render(); });
  select(container, '#j-group').addEventListener('change', (e) => {
    groupBy = (e.target as HTMLSelectElement).value as GroupMode;
    render();
  });
  qs(container, '#j-filter-btn').addEventListener('click', openFilterModal);
  qs(container, '#j-starred-btn').addEventListener('click', () => { starredOnly = !starredOnly; render(); });
  qs(container, '#j-sort-btn').addEventListener('click', () => {
    sortDir = sortDir === 'desc' ? 'asc' : 'desc';
    render();
  });
  qs(container, '#j-expand-all').addEventListener('click', () => { collapsedGroups = new Set(); render(); });
  qs(container, '#j-collapse-all').addEventListener('click', () => {
    collapsedGroups = new Set(groupsOf(observations.filter(matches)).keys());
    render();
  });

  qs(container, '#j-bulk-cancel').addEventListener('click', () => { exitSelectionMode(); render(); });
  qs(container, '#j-bulk-edit').addEventListener('click', () => void onBulkEditSelected());
  const bulkExportBtn = qs<HTMLButtonElement>(container, '#j-bulk-export-btn');
  const bulkExportMenu = qs(container, '#j-bulk-export-menu');
  bulkExportBtn.addEventListener('click', (e) => { e.stopPropagation(); bulkExportMenu.hidden = !bulkExportMenu.hidden; });
  bulkExportMenu.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-fmt]');
    if (!b) return;
    bulkExportMenu.hidden = true;
    const selectedObs = observations.filter((o) => selectedIds.has(o.id));
    if (b.dataset.fmt === 'excel') exportObservationsExcel(selectedObs);
    else void withBusyButton(bulkExportBtn, 'מייצא...', () => exportObservationsPdf(selectedObs))
      .catch((err: Error) => toast('הפקת ה-PDF נכשלה: ' + err.message, true, 5000));
  });
  document.addEventListener('click', (e) => {
    if (!bulkExportMenu.hidden && !(e.target as HTMLElement).closest('.export-wrap')) bulkExportMenu.hidden = true;
  });
}

function exitSelectionMode(): void {
  selectionMode = false;
  selectedIds = new Set();
}

async function onBulkEditSelected(): Promise<void> {
  if (!selectedIds.size) return;
  const result = await openBulkEditModal(selectedIds.size, observations);
  if (!result) return;
  const changeParts = summarizeBulkEdit(result);
  let confirmMsg = `לעדכן ${selectedIds.size} תצפיות: ${changeParts.join(', ')}? הפעולה אינה הפיכה אוטומטית.`;
  if (result.seriesId) {
    // An observation belongs to at most one series ever — flag upfront how
    // many of the selection would be skipped rather than silently moved out
    // of whatever series they're already tracked under.
    const alreadyElsewhere = observations.filter((o) => selectedIds.has(o.id) && o.seriesId && o.seriesId !== result.seriesId).length;
    if (alreadyElsewhere) {
      confirmMsg += ` שימו לב: ${alreadyElsewhere} מהתצפיות שנבחרו כבר משויכות למעקב אחר ולא ישויכו מחדש — תצפית משויכת ליומן מעקב אחד בלבד.`;
    }
  }
  if (!(await confirmDialog(confirmMsg, 'עדכון'))) return;
  const { updated, seriesSkipped } = await applyBulkEdit([...selectedIds], result);
  exitSelectionMode();
  await activate();
  toast(seriesSkipped
    ? `${updated} תצפיות עודכנו ✓ (${seriesSkipped} כבר היו משויכות למעקב אחר ולא שונו)`
    : `${updated} תצפיות עודכנו ✓`);
}

/** Drill-down from the stats tab / home screen: pre-applies exactly one of a
 * single-value filter, a date range, or a grouping mode, clearing the rest. */
export function setParams(params: ViewParams): void {
  if (params.year != null) {
    calendarMode = true;
    pendingCalendarYear = params.year;
  }
  if (params.filterSpecies || params.filterLocation || params.filterTag) {
    selectedSpecies = params.filterSpecies ? new Set([params.filterSpecies]) : new Set();
    selectedLocations = params.filterLocation ? new Set([params.filterLocation]) : new Set();
    selectedTags = params.filterTag ? new Set([params.filterTag]) : new Set();
    filterFrom = '';
    filterTo = '';
    filterSeriesId = '';
    query = '';
    groupBy = 'none';
    return;
  }
  if (params.filterSeriesId) {
    filterSeriesId = params.filterSeriesId;
    selectedSpecies = new Set();
    selectedLocations = new Set();
    selectedTags = new Set();
    filterFrom = '';
    filterTo = '';
    query = '';
    groupBy = 'none';
    sortDir = 'asc';
    return;
  }
  if (params.filterFrom !== undefined || params.filterTo !== undefined) {
    filterFrom = params.filterFrom || '';
    filterTo = params.filterTo || '';
    selectedSpecies = new Set();
    selectedLocations = new Set();
    selectedTags = new Set();
    filterSeriesId = '';
    query = '';
    groupBy = 'none';
    return;
  }
  if (params.groupBy) {
    groupBy = params.groupBy;
    selectedSpecies = new Set();
    selectedLocations = new Set();
    selectedTags = new Set();
    filterFrom = '';
    filterTo = '';
    filterSeriesId = '';
    query = '';
  }
}

export async function activate(): Promise<void> {
  observations = await listObservations();
  render();
}

function matches(o: Observation): boolean {
  const q = query.trim().toLowerCase();
  if (q) {
    const haystack = [o.locationName, ...o.tags, o.notes, ...speciesNames(o)].join(' ').toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  if (selectedTags.size) {
    const bucket = o.tags.length ? o.tags : ['(ללא תגית)'];
    if (!bucket.some((t) => selectedTags.has(t))) return false;
  }
  if (selectedLocations.size && !selectedLocations.has(o.locationName || '(ללא מיקום)')) return false;
  if (selectedSpecies.size && !speciesNames(o).some((s) => selectedSpecies.has(s))) return false;
  if (starredOnly && !o.starred) return false;
  if (filterSeriesId && o.seriesId !== filterSeriesId) return false;
  const day = o.dateTime.slice(0, 10);
  if (filterFrom && day < filterFrom) return false;
  if (filterTo && day > filterTo) return false;
  return true;
}

/* ---------- advanced filter modal ---------- */

function openFilterModal(): void {
  const tags = [...new Set(observations.flatMap((o) => (o.tags.length ? o.tags : ['(ללא תגית)'])))].sort((a, b) => a.localeCompare(b, 'he'));
  const locations = [...new Set(observations.map((o) => o.locationName || '(ללא מיקום)'))].sort((a, b) => a.localeCompare(b, 'he'));
  const species = [...new Set(observations.flatMap(speciesNames))].sort((a, b) => a.localeCompare(b, 'he'));

  const localSets: Record<'tag' | 'location' | 'species', Set<string>> = {
    tag: new Set(selectedTags),
    location: new Set(selectedLocations),
    species: new Set(selectedSpecies),
  };

  const section = (title: string, group: 'tag' | 'location' | 'species', values: string[]): string => `
    <div class="filter-modal-section">
      <h4>${escapeHtml(title)}</h4>
      <div class="filter-modal-checks">
        ${values.map((v) => `
          <label class="filter-modal-check">
            <input type="checkbox" data-group="${group}" value="${escapeHtml(v)}" ${localSets[group].has(v) ? 'checked' : ''}>
            <span>${escapeHtml(v)}</span>
          </label>`).join('') || '<p class="hint">אין ערכים</p>'}
      </div>
    </div>`;

  const wrap = document.createElement('div');
  wrap.className = 'filter-modal';
  wrap.innerHTML = `
    <h3>סינון מתקדם</h3>
    ${section('תגיות', 'tag', tags)}
    ${section('מיקום', 'location', locations)}
    ${section('מין', 'species', species)}
    <div class="modal-actions">
      <button type="button" class="btn btn-primary" id="filter-apply">החלת סינון</button>
      <button type="button" class="btn" id="filter-clear">נקה סינון</button>
    </div>
  `;
  const close = showModal(wrap);

  wrap.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const group = cb.dataset.group as 'tag' | 'location' | 'species';
      if (cb.checked) localSets[group].add(cb.value);
      else localSets[group].delete(cb.value);
    });
  });
  wrap.querySelector('#filter-apply')!.addEventListener('click', () => {
    selectedTags = localSets.tag;
    selectedLocations = localSets.location;
    selectedSpecies = localSets.species;
    filterSeriesId = '';
    close();
    render();
  });
  wrap.querySelector('#filter-clear')!.addEventListener('click', () => {
    selectedTags = new Set();
    selectedLocations = new Set();
    selectedSpecies = new Set();
    filterSeriesId = '';
    close();
    render();
  });
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function monthKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Most grouping modes place an observation in exactly one group; 'tag' is
 * multi-valued, so an observation with several tags appears once under
 * each — hence this always returns an array. */
function groupKeysOf(o: Observation): { key: string; label: string }[] {
  switch (groupBy) {
    case 'day': {
      const key = dayKey(o.dateTime);
      const label = new Date(o.dateTime).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      return [{ key, label }];
    }
    case 'month': {
      const key = monthKey(o.dateTime);
      const label = new Date(o.dateTime).toLocaleDateString('he-IL', { month: 'long', year: 'numeric' });
      return [{ key, label }];
    }
    case 'location': {
      const label = o.locationName || '(ללא מיקום)';
      return [{ key: label, label }];
    }
    case 'tag': {
      const tags = o.tags.length ? o.tags : ['(ללא תגית)'];
      return tags.map((t) => ({ key: t, label: t }));
    }
    default:
      return [{ key: '', label: '' }];
  }
}

function groupsOf(list: Observation[]): Map<string, { label: string; items: Observation[] }> {
  const groups = new Map<string, { label: string; items: Observation[] }>();
  for (const o of list) {
    for (const { key, label } of groupKeysOf(o)) {
      (groups.get(key) ?? groups.set(key, { label, items: [] }).get(key)!).items.push(o);
    }
  }
  return groups;
}

function render(): void {
  // open ones on top: unsaved ones from the form, then the ongoing one
  qs(container, '#j-drafts').innerHTML = draftBannersHtml();
  const open = observations.filter((o) => o.status === 'active' && !o.deleted)
    .sort((a, b) => ((a.startTime || a.dateTime) < (b.startTime || b.dateTime) ? 1 : -1));
  qs(container, '#j-va-bar').innerHTML = voiceAssistantBarHtml(open[0], false);
  const calendarToggle = qs(container, '#j-calendar-toggle');
  calendarToggle.classList.toggle('active', calendarMode);
  // In the calendar the search row is gone, so this is the only way back to
  // the list — it can't fold away behind ⋯ there.
  calendarToggle.classList.toggle('view-tool', !calendarMode);
  qs(container, '#j-list-controls').hidden = calendarMode;
  qs(container, '#cards-feed-wrap').hidden = calendarMode;
  const calendarPanelEl = qs(container, '#j-calendar-panel');
  calendarPanelEl.hidden = !calendarMode;
  if (calendarMode) {
    qs(container, '#j-bulk-toolbar').hidden = true;
    if (!calendarMounted) { calendarPanel.init(calendarPanelEl); calendarMounted = true; }
    if (pendingCalendarYear != null) {
      calendarPanel.setParams({ year: pendingCalendarYear });
      pendingCalendarYear = undefined;
    }
    void calendarPanel.activate();
    return;
  }

  input(container, '#j-q').value = query;
  select(container, '#j-group').value = groupBy;
  const filterCount = selectedTags.size + selectedLocations.size + selectedSpecies.size;
  const badge = qs(container, '#j-filter-badge');
  badge.hidden = !filterCount;
  badge.textContent = String(filterCount);
  qs(container, '#j-filter-btn').classList.toggle('active', !!filterCount);
  qs(container, '#j-starred-btn').classList.toggle('active', starredOnly);
  markToolsFiltered(container, 'j-tools-btn', !!filterCount || starredOnly);
  qs<HTMLButtonElement>(container, '#j-expand-all').hidden = groupBy === 'none';
  qs<HTMLButtonElement>(container, '#j-collapse-all').hidden = groupBy === 'none';
  const sortBtn = qs(container, '#j-sort-btn');
  sortBtn.innerHTML = icon('sortArrows', sortDir === 'asc' ? 'icon-flip' : '');
  sortBtn.title = sortDir === 'desc' ? 'מוצג: מהחדש לישן' : 'מוצג: מהישן לחדש';
  syncViewModeToggle(container, 'j-view-mode', displayMode);
  qs(container, '#j-bulk-toolbar').hidden = !selectionMode;
  qs(container, '#j-bulk-count').textContent = selectionMode ? `${selectedIds.size} נבחרו` : '';

  const wrap = qs(container, '#cards-feed-wrap');
  wrap.innerHTML = '';
  if (!observations.length) {
    wrap.innerHTML = '<p style="color:var(--ink-soft)">אין עדיין תצפיות — הוסיפו תצפית עם כפתור ההוספה.</p>';
    return;
  }

  // observations is DB-sorted newest-first; asc just reverses that.
  const filtered = observations.filter(matches);
  const list = sortDir === 'asc' ? [...filtered].reverse() : filtered;
  if (!list.length) {
    wrap.innerHTML = '<p style="color:var(--ink-soft)">אין תצפיות תואמות לסינון.</p>';
    return;
  }

  const feed = document.createElement('div');
  feed.className = 'cards-feed';
  wrap.appendChild(feed);

  if (groupBy === 'none') {
    appendItems(feed, list);
    return;
  }

  const groups = groupsOf(list);
  const keys = [...groups.keys()].sort((a, b) => {
    if (groupBy !== 'day' && groupBy !== 'month') return a.localeCompare(b, 'he');
    const cmp = a < b ? -1 : a > b ? 1 : 0;
    return sortDir === 'desc' ? -cmp : cmp;
  });
  for (const key of keys) {
    const group = groups.get(key)!;
    const collapsed = collapsedGroups.has(key);
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'cards-group-head';
    head.dataset.group = key;
    head.innerHTML = `
      <span>${escapeHtml(group.label)} <span class="cards-group-n">${group.items.length}</span></span>
      <span class="sp-caret">${collapsed ? '▼' : '▲'}</span>`;
    head.addEventListener('click', () => {
      if (collapsedGroups.has(key)) collapsedGroups.delete(key);
      else collapsedGroups.add(key);
      render();
    });
    feed.appendChild(head);
    if (!collapsed) appendItems(feed, group.items);
  }
}

/** Renders `items` as full cards (list), a tile grid (square/rect), or a
 * spreadsheet-style table (table mode). */
function appendItems(feed: HTMLElement, items: Observation[]): void {
  if (displayMode === 'list') {
    items.forEach((o, i) => {
      const el = cardWithClick(o);
      if (i % 2 === 1) el.classList.add('row-alt');
      feed.appendChild(el);
    });
    return;
  }
  if (displayMode === 'table') {
    feed.appendChild(tableWithClick(items));
    return;
  }
  const grid = document.createElement('div');
  grid.className = `obs-tile-grid obs-tile-grid-${displayMode}`;
  for (const o of items) grid.appendChild(tileWithClick(o));
  feed.appendChild(grid);
}

type TableSortKey = 'dateTime' | 'species' | 'quantity' | 'locationName' | 'tags';
/** Excel-style per-column sort, independent of the toolbar's chronological
 * sortDir — only used while displayMode === 'table'. */
let tableSortBy: TableSortKey | null = null;
let tableSortDir: SortDir = 'desc';

function sortForTable(items: Observation[]): Observation[] {
  if (!tableSortBy) return items;
  const dir = tableSortDir === 'asc' ? 1 : -1;
  const byDate = (a: Observation, b: Observation): number => (a.dateTime || '').localeCompare(b.dateTime || '');
  const arr = [...items];
  arr.sort((a, b) => {
    let r: number;
    switch (tableSortBy) {
      case 'quantity': r = totalQuantity(a) - totalQuantity(b); break;
      case 'species': r = speciesLabel(a).localeCompare(speciesLabel(b), 'he'); break;
      case 'locationName': r = (a.locationName || '').localeCompare(b.locationName || '', 'he'); break;
      case 'tags': r = (a.tags[0] || '').localeCompare(b.tags[0] || '', 'he'); break;
      default: r = byDate(a, b); break;
    }
    if (r === 0) r = byDate(a, b);
    return r * dir;
  });
  return arr;
}

/** Per-column "autofilter" kinds — each maps to one of the journal's own
 * filter Sets, so a column filter icon and the advanced-filter modal always
 * agree on what's currently applied. */
type ColumnFilterKind = 'species' | 'location' | 'tag';

function columnFilterSet(kind: ColumnFilterKind): Set<string> {
  return kind === 'species' ? selectedSpecies : kind === 'location' ? selectedLocations : selectedTags;
}

function columnFilterValues(kind: ColumnFilterKind): string[] {
  if (kind === 'species') return [...new Set(observations.flatMap(speciesNames))].sort((a, b) => a.localeCompare(b, 'he'));
  if (kind === 'location') return [...new Set(observations.map((o) => o.locationName || '(ללא מיקום)'))].sort((a, b) => a.localeCompare(b, 'he'));
  return [...new Set(observations.flatMap((o) => (o.tags.length ? o.tags : ['(ללא תגית)'])))].sort((a, b) => a.localeCompare(b, 'he'));
}

/** Excel-style column autofilter: a small checkbox-list dialog scoped to
 * just one column, sharing state with the journal's combined advanced
 * filter modal (openFilterModal) so the filter badge/count stay in sync. */
function openColumnFilterModal(kind: ColumnFilterKind, title: string): void {
  const values = columnFilterValues(kind);
  const local = new Set(columnFilterSet(kind));
  const wrap = document.createElement('div');
  wrap.className = 'filter-modal';
  wrap.innerHTML = `
    <h3>סינון: ${escapeHtml(title)}</h3>
    <div class="filter-modal-checks">
      ${values.map((v) => `
        <label class="filter-modal-check">
          <input type="checkbox" value="${escapeHtml(v)}" ${local.has(v) ? 'checked' : ''}>
          <span>${escapeHtml(v)}</span>
        </label>`).join('') || '<p class="hint">אין ערכים</p>'}
    </div>
    <div class="modal-actions">
      <button type="button" class="btn btn-primary" id="col-filter-apply">החלת סינון</button>
      <button type="button" class="btn" id="col-filter-clear">נקה סינון</button>
    </div>`;
  const close = showModal(wrap);
  wrap.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((cb) => {
    cb.addEventListener('change', () => { if (cb.checked) local.add(cb.value); else local.delete(cb.value); });
  });
  wrap.querySelector('#col-filter-apply')!.addEventListener('click', () => {
    if (kind === 'species') selectedSpecies = local;
    else if (kind === 'location') selectedLocations = local;
    else selectedTags = local;
    close();
    render();
  });
  wrap.querySelector('#col-filter-clear')!.addEventListener('click', () => {
    if (kind === 'species') selectedSpecies = new Set();
    else if (kind === 'location') selectedLocations = new Set();
    else selectedTags = new Set();
    close();
    render();
  });
}

function filterIconHtml(kind: ColumnFilterKind): string {
  const active = columnFilterSet(kind).size > 0;
  return `<button type="button" class="th-filter-btn${active ? ' active' : ''}" data-filter="${kind}" title="סינון" aria-label="סינון">${icon('filter')}</button>`;
}

function sortIndHtml(key: TableSortKey): string {
  return `<span class="sort-ind">${tableSortBy === key ? (tableSortDir === 'asc' ? ' ▲' : ' ▼') : ''}</span>`;
}

/** Short "weekday dd.mm hh:mm" (no year) — the table's own date/time cell is
 * too narrow on a phone for the app-wide fmtDateTime's full "dd.mm.yyyy". */
function fmtDateTimeCompact(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const weekday = d.toLocaleDateString('he-IL', { weekday: 'narrow' });
  const date = d.toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit' });
  const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
  return `${weekday} ${date} ${time}`;
}

/** One row per observation, all relevant columns, with a frozen (sticky)
 * header — reuses table.ts's `.table-wrap`/`.obs-table` styling. Column
 * headers double as Excel-style sort/filter controls, on top of the
 * journal's own compact search/group toolbar. The selection checkbox
 * column feeds the same `selectedIds`/`selectionMode` bulk-edit toolbar the
 * list view's long-press gesture uses. */
function tableWithClick(items: Observation[]): HTMLElement {
  const sorted = sortForTable(items);
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  wrap.innerHTML = `
    <table class="obs-table obs-table-compact">
      <thead>
        <tr>
          <th style="width:24px"><input type="checkbox" class="j-tbl-sel-all" title="בחירת כל המוצג"></th>
          <th class="col-seq" style="width:30px">#</th>
          <th class="sortable" data-sort="dateTime">תאריך${sortIndHtml('dateTime')}</th>
          <th class="sortable" data-sort="species">מין וכמות${sortIndHtml('species')}${filterIconHtml('species')}</th>
          <th class="sortable" data-sort="locationName">מיקום${sortIndHtml('locationName')}${filterIconHtml('location')}</th>
          <th>תגיות${filterIconHtml('tag')}</th>
          <th class="col-observers">צופים</th>
          <th class="col-media" style="width:40px">מדיה</th>
          <th class="col-notes">הערות</th>
        </tr>
      </thead>
      <tbody></tbody>
    </table>`;
  const tbody = wrap.querySelector('tbody')!;
  tbody.innerHTML = sorted.map(tableRowHtml).join('');
  wireTagBadges(tbody);

  const selAll = wrap.querySelector<HTMLInputElement>('.j-tbl-sel-all')!;
  const selectedHere = items.filter((o) => selectedIds.has(o.id)).length;
  selAll.checked = items.length > 0 && selectedHere === items.length;
  selAll.indeterminate = selectedHere > 0 && selectedHere < items.length;
  selAll.addEventListener('change', () => {
    selectionMode = true;
    items.forEach((o) => (selAll.checked ? selectedIds.add(o.id) : selectedIds.delete(o.id)));
    if (!selectedIds.size) selectionMode = false;
    render();
  });

  wrap.querySelector('thead')!.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const filterBtn = target.closest<HTMLButtonElement>('.th-filter-btn');
    if (filterBtn) {
      e.stopPropagation();
      const kind = filterBtn.dataset.filter as ColumnFilterKind;
      const title = kind === 'species' ? 'מין' : kind === 'location' ? 'מיקום' : 'תגיות';
      openColumnFilterModal(kind, title);
      return;
    }
    const th = target.closest<HTMLElement>('th.sortable');
    if (!th) return;
    const key = th.dataset.sort as TableSortKey;
    if (tableSortBy === key) tableSortDir = tableSortDir === 'asc' ? 'desc' : 'asc';
    else { tableSortBy = key; tableSortDir = key === 'dateTime' ? 'desc' : 'asc'; }
    render();
  });

  tbody.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const tr = target.closest<HTMLElement>('tr[data-id]');
    if (!tr) return;
    const id = tr.dataset.id!;
    if (target.classList.contains('row-sel')) {
      selectionMode = true;
      if ((target as HTMLInputElement).checked) selectedIds.add(id); else selectedIds.delete(id);
      if (!selectedIds.size) selectionMode = false;
      render();
      return;
    }
    if (target.closest('.media-link-icon')) return;
    navigate('detail', { viewId: id });
  });
  return wrap;
}

function tableRowHtml(o: Observation): string {
  const hasPhotos = allImages(o).length > 0;
  const mediaHref = o.mediaLink ? safeHttpUrl(o.mediaLink) : null;
  const hasCoords = o.lat != null && o.lng != null;
  const coordInd = hasCoords ? ` <span class="coord-ind" title="${escapeHtml(fmtCoords(o.lat, o.lng))}">${icon('compass')}</span>` : '';
  const mediaCell = `${hasPhotos ? `<span class="media-indicator" title="כולל תמונות מצורפות">${icon('camera')}</span>` : ''}`
    + `${mediaHref ? `<a href="${escapeHtml(mediaHref)}" target="_blank" rel="noopener" class="media-indicator media-link-icon" title="פתיחת התמונות/סרטונים בענן">${icon('link')}</a>` : ''}`;
  return `
    <tr data-id="${o.id}" class="${selectedIds.has(o.id) ? 'selected' : ''}">
      <td><input type="checkbox" class="row-sel" ${selectedIds.has(o.id) ? 'checked' : ''}></td>
      <td class="num col-seq">${o.seqNo ? `#${o.seqNo}` : ''}</td>
      <td class="num">${fmtDateTimeCompact(o.dateTime)}</td>
      <td class="species-cell"><strong>${escapeHtml(speciesLabel(o))}</strong> <span class="species-qty">× ${totalQuantity(o)}</span></td>
      <td class="location-cell">${o.status === 'active' ? '<span class="obs-open-badge">פתוחה</span> ' : ''}${escapeHtml(o.locationName || '')}${coordInd}</td>
      <td>${o.tags.length ? tagBadgesHtml(o.tags) : ''}</td>
      <td class="col-observers">${o.observers?.length ? escapeHtml(o.observers.join(', ')) : ''}</td>
      <td class="col-media">${mediaCell}</td>
      <td class="notes-cell col-notes" title="${escapeHtml(o.notes || '')}">${escapeHtml((o.notes || '').replace(/\s+/g, ' '))}</td>
    </tr>`;
}

function cardWithClick(o: Observation): HTMLElement {
  if (selectionMode) return selectableCard(o);
  const card = renderObservationSummary(o);
  const wrapped = wrapSwipeActions(card, {
    onTap: (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('.place-link, .media-link-icon')) return;
      navigate('detail', { viewId: o.id });
    },
    onEdit: () => navigate('form', { editId: o.id }),
    onDelete: () => void onSwipeDelete(o),
  });
  attachLongPress(wrapped, () => {
    selectionMode = true;
    selectedIds.add(o.id);
    render();
  });
  return wrapped;
}

/** A simplified, checkbox-style row shown once selection mode is active —
 * tapping anywhere toggles the observation instead of opening its detail
 * view or revealing swipe actions. */
function selectableCard(o: Observation): HTMLElement {
  const card = renderObservationSummary(o);
  const checked = selectedIds.has(o.id);
  const wrap = document.createElement('div');
  wrap.className = `select-item${checked ? ' select-item-checked' : ''}`;
  wrap.innerHTML = `<span class="select-check">${icon('check')}</span>`;
  wrap.appendChild(card);
  wrap.addEventListener('click', () => {
    if (selectedIds.has(o.id)) selectedIds.delete(o.id); else selectedIds.add(o.id);
    if (!selectedIds.size) selectionMode = false;
    render();
  });
  return wrap;
}

/** Fires `onLongPress` after a ~500ms hold that doesn't move much and isn't
 * released early — independent of swipe-actions.ts's own gesture handling,
 * since both listen on the same element without interfering with each other. */
function attachLongPress(el: HTMLElement, onLongPress: () => void): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;
  const clear = (): void => { if (timer) { clearTimeout(timer); timer = null; } };
  el.addEventListener('pointerdown', (e: PointerEvent) => {
    startX = e.clientX;
    startY = e.clientY;
    clear();
    timer = setTimeout(() => { timer = null; onLongPress(); }, LONG_PRESS_MS);
  });
  el.addEventListener('pointermove', (e: PointerEvent) => {
    if (!timer) return;
    if (Math.abs(e.clientX - startX) > LONG_PRESS_MOVE_TOLERANCE || Math.abs(e.clientY - startY) > LONG_PRESS_MOVE_TOLERANCE) clear();
  });
  el.addEventListener('pointerup', clear);
  el.addEventListener('pointercancel', clear);
}

async function onSwipeDelete(o: Observation): Promise<void> {
  if (!(await confirmDialog('למחוק את התצפית?', 'מחיקה'))) return;
  await deleteObservation(o.id);
  observations = observations.filter((x) => x.id !== o.id);
  render();
}

function tileWithClick(o: Observation): HTMLElement {
  const tile = renderObservationTile(o, displayMode === 'rect' ? 'rect' : 'square');
  tile.addEventListener('click', () => navigate('detail', { viewId: o.id }));
  return tile;
}

// Called by the FAB in the app chrome.
export function newObservation(): void {
  navigate('form');
}
