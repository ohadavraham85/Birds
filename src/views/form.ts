/* views/form.ts — טופס הדיווח האחוד. נפתח מכפתור ה-➕ ביומן או מלחיצה על סיכה
 * במפה (עם קואורדינטות). תומך בכמה מיני ציפור, ולכל מין: כמות, הערה ותמונות
 * משלו. פרויקט/מיקום נבחרים מרשימה נפתחת עם אפשרות ליצירת ערך חדש. */

import {
  saveObservation, getObservation, listObservations,
  saveMedia, getMedia, mediaForObservation, deleteMedia, listLocationRows, listTagRows, addTag, listObserverRows, addObserver, saveTrack, getTrack,
  listSeriesRows, getSeries, lastSeriesForSpecies, onDataChanged, deleteObservation,
} from '../db/repository';
import { listAllKnownSpecies, listRegionSpecies, regionObservations, packSpecies, resolveSpeciesName, speciesComboOptions, activeRegion, ensureTanzaniaTags, israelAbundance, packAbundance } from '../lib/regions';
import { SPECIES_DETAILS } from '../data/species-data';
import { seriesDayLabel, openCreateSeriesModal } from '../lib/series';
import { toast, toLocalInputValue, fromLocalInputValue, safeHttpUrl, confirmDialog, showModal } from '../lib/ui';
import { haptic } from '../lib/haptics';
import { escapeHtml } from '../lib/markdown';
import { getImageObjectUrl } from '../lib/media';
import { pickFromGallery } from '../lib/photo-picker';
import { resolvePhotoDate } from '../lib/exif';
import { pickLocation } from '../lib/location-picker';
import { wireCombo } from '../lib/combo';
import { entriesOf, entryImages, speciesNames } from '../lib/observation';
import { startTracking, stopTracking, isTracking, elapsedMs, snapshot, seedFromDraft, distanceMetersSoFar, fmtDistance, lastPoint, haversineMeters, onTrackError } from '../lib/gps-track';
import { isVoiceDictationSupported, startDictation, stopDictation, isDictating } from '../lib/voice-dictation';
import { parseObservationVoice } from '../lib/voice-parse';
import { renderTrackPreview } from '../lib/track-preview';
import { createLiveTrackMap, type LiveTrackMap } from '../lib/track-map';
import { saveDraft, loadDraft, clearDraft, listDrafts, type ObservationDraft } from '../lib/draft';
import { qs, input } from '../lib/dom';
import { icon } from '../lib/icons';
import { wireDropdown } from '../lib/dropdown-select';
import { navigate, goBack } from '../main';
import type { ViewParams } from './view';
import type { Observation, ObservationImage, SpeciesEntry, LocationRow, ObservationTrack, TagRow, ObserverRow, TrackReportPin, SeriesRow } from '../types';

interface PendingImage { id: string; file: File; url: string }
interface RowImages { pending: PendingImage[]; kept: ObservationImage[] }

const DEFAULT_TAG_COLORS = ['#2e7d32', '#1565c0', '#c62828', '#6a1b9a', '#ef6c00', '#00838f'];
/** Auto-selected tag for every brand-new observation (still changeable) —
 * created once on first use if this household doesn't have it yet. */
const DEFAULT_TAG_NAME = 'כללי';

let container: HTMLElement;
let speciesCache: string[] = [];
let seenSpeciesCache: string[] = [];
/** speciesCache reordered so species this household has logged before come
 * first (still alphabetical within each group) — used for the species
 * combo's typed-letter matches, so a species you've actually seen surfaces
 * ahead of one you haven't, instead of a flat alphabetical merge of both. */
let speciesSuggestOrder: string[] = [];
let availableTags: TagRow[] = [];
let selectedTags = new Set<string>();
let availableObservers: ObserverRow[] = [];
let selectedObservers = new Set<string>();
/** The "מעקב" (tracking series) this observation is linked to, if any — see
 * types.ts's SeriesRow / Observation.seriesId and lib/series.ts. */
let linkedSeriesId: string | null = null;
let linkedSeriesCache: SeriesRow | null = null;
let locationSuggestions: string[] = [];
let editId: string | null = null;
let prefillSpecies: string | null = null;
let prefillCoords: { lat: number; lng: number } | null = null;
let prefillLocationName: string | null = null;
let prefillDate: string | null = null;
let prefillEntries: { species: string; quantity: number; note?: string }[] | null = null;
let prefillTags: string[] | null = null;
let prefillNotes: string | null = null;
let prefillMediaId: string | null = null;
let prefillSeriesId: string | null = null;
let resumeDraftRequested = false;
let resumeDraftId: string | null = null;
let draftInterval: ReturnType<typeof setInterval> | null = null;
let draftSaveDebounce: ReturnType<typeof setTimeout> | null = null;
/** Set right before onSave()'s own navigate('cards') on a successful save —
 * that navigate() triggers the router's deactivate() just like leaving any
 * other way (tab switch, back), which would otherwise re-persist the draft
 * this same save() just cleared a moment earlier. */
let justSaved = false;
let obsId = '';
let savedLocations = new Map<string, LocationRow>();
let currentLat: number | null = null;
let currentLng: number | null = null;
/** True while currentLat/Lng are only the saved location's stand-in point
 * (no real GPS fix or map pick yet) — a real point replaces them. */
let coordsLocked = false;
let trackTimerHandle: ReturnType<typeof setInterval> | null = null;
/** The observation's already-saved track when editing (if any) — the first
 * toggle-on of this edit session seeds the recorder from it so continuing
 * appends onto the existing route instead of starting over. */
let existingTrackForEdit: ObservationTrack | null = null;
let seededFromExistingTrack = false;
/** Species reported while GPS recording was active this session — dropped
 * at the live position when a species row first gets a name, and again on
 * each "+" quantity-stepper press. Seeded from any prior save when
 * continuing an edit-session recording (see loadForEdit). */
let reportPins: TrackReportPin[] = [];
/** Rows that have already dropped their "new species" pin, so re-editing
 * the same row's text (e.g. fixing a typo) doesn't drop a second one. */
const pinnedSpeciesRows = new WeakSet<HTMLElement>();
const rowImages = new WeakMap<HTMLElement, RowImages>();

/* ---------- species row swipe/long-press-to-delete ---------- */

const SPECIES_SWIPE_OPEN_PX = 84;
const SPECIES_SWIPE_TAP_THRESHOLD = 8;
let openSpeciesSwipeWrap: HTMLElement | null = null;

function closeSpeciesSwipe(wrap: HTMLElement): void {
  const front = wrap.querySelector<HTMLElement>('.sp-swipe-front');
  if (front) front.style.transform = 'translateX(0)';
  wrap.classList.remove('sp-swipe-open');
  if (openSpeciesSwipeWrap === wrap) openSpeciesSwipeWrap = null;
}

/** Drops a report pin at the current live GPS position — a no-op unless a
 * recording is actively in progress (per the feature's own scope: pins are
 * only meaningful while GPS is actually tracking "here, right now"). */
function dropReportPin(species: string, kind: TrackReportPin['kind'], count?: number): void {
  const name = species.trim();
  if (!name || !isTracking()) return;
  const p = lastPoint();
  if (!p) return;
  reportPins.push({ lat: p.lat, lng: p.lng, species: name, kind, t: p.t, ...(count && count > 1 ? { count } : {}) });
  scheduleDraftSave();
}

/** A freshly-added species row defaults to "נוכח" (present — seen, but not
 * yet counted) rather than opening straight at a count of 1; tapping "+"
 * the first time is what actually starts counting, from 1. Represented as
 * quantity 0 in the DOM/draft so the stepper's existing +/- math (and the
 * `Math.max(1, … || 1)` already used everywhere a row's quantity is read
 * for saving/merging) treats it as "at least 1 was seen" without any
 * schema change — this only toggles which of the number input vs. the
 * label is shown. */
/* ---------- the quantity dial ----------
 * Instead of − / +: hold the number and drag up (more) or down (less). While
 * dragging, an enlarged reel above the finger moves smoothly with it (not in
 * jumps), each number crossing the middle buzzes, and a tag shows how much
 * was added since the press. One number per 28 px of drag keeps it
 * controllable — a swipe can't run the count up by a hundred by mistake.
 * A short tap opens the number for typing. */
const DIAL_STEP_PX = 28;
const REEL_ROW = 42;

/** The enlarged reel shown above the finger while dragging (the finger hides the real dial). */
function dialPopup(dial: HTMLElement): { update: (v: number, start: number, frac: number) => void; remove: () => void } {
  const pop = document.createElement('div');
  pop.className = 'qd-pop';
  pop.setAttribute('aria-hidden', 'true');
  pop.innerHTML = '<span class="qd-pop-delta" dir="ltr"></span><div class="qd-pop-window"><div class="qd-reel"></div></div>';
  document.body.appendChild(pop);
  // positions on screen are in zoomed pixels; the popup's own CSS pixels get zoomed too
  const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const b = dial.getBoundingClientRect();
  const r = { left: b.left / z, top: b.top / z, bottom: b.bottom / z, width: b.width / z };
  const W = 118;
  const H = 200;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth / z - W - 8, r.left + r.width / 2 - W / 2))}px`;
  // above the dial, or below it when there's no room above
  pop.style.top = `${r.top - H - 14 >= 8 ? r.top - H - 14 : r.bottom + 14}px`;
  const reel = pop.querySelector<HTMLElement>('.qd-reel')!;
  const delta = pop.querySelector<HTMLElement>('.qd-pop-delta')!;
  let built = -1;
  const update = (v: number, start: number, frac: number): void => {
    if (built !== v) {
      built = v;
      // v+4 at the top … v-4 at the bottom; the reel's middle row is v
      let html = '';
      for (let k = 4; k >= -4; k--) html += `<span class="qd-reel-n" data-k="${k}">${v + k >= 0 ? (v + k === 0 ? 'נוכח' : v + k) : ''}</span>`;
      reel.innerHTML = html;
    }
    // dragging up brings the next number down into the middle, smoothly
    const shift = frac * REEL_ROW;
    reel.style.transform = `translateY(${shift}px)`;
    reel.querySelectorAll<HTMLElement>('.qd-reel-n').forEach((el) => {
      const dist = Math.abs(Number(el.dataset.k) - frac);
      el.style.opacity = String(Math.max(0.12, 1 - dist * 0.32));
      el.style.transform = `scale(${Math.max(0.55, 1 - dist * 0.22)})`;
    });
    const d = v - start;
    delta.textContent = d > 0 ? `+${d}` : d < 0 ? String(d) : '±0';
    delta.className = `qd-pop-delta${d > 0 ? ' up' : d < 0 ? ' down' : ''}`;
  };
  return { update, remove: () => pop.remove() };
}

function wireQtyDial(dial: HTMLElement, input: HTMLInputElement, onChange: () => void): void {
  const value = (): number => Math.max(0, parseInt(input.value, 10) || 0);
  const paint = (): void => {
    const v = value();
    dial.querySelector<HTMLElement>('.qd-next')!.textContent = String(v + 1);
    dial.querySelector<HTMLElement>('.qd-prev')!.textContent = v > 0 ? String(v - 1) : '';
  };
  paint();
  input.addEventListener('input', paint);
  input.addEventListener('change', paint);
  input.addEventListener('blur', () => { input.readOnly = true; });
  dial.addEventListener('pointerdown', (e) => {
    if (!input.readOnly) return; // typing — leave the field alone
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startT = Date.now();
    const startV = value();
    let moved = false;
    let shown = startV;
    dial.setPointerCapture(e.pointerId);
    dial.classList.add('turning');
    // the enlarged reel appears once it's clear this is a drag, not a tap
    let pop: ReturnType<typeof dialPopup> | null = null;
    const popTimer = setTimeout(() => { if (!pop) { pop = dialPopup(dial); pop.update(shown, startV, 0); } }, 160);
    const move = (ev: PointerEvent): void => {
      const dy = startY - ev.clientY; // up = more
      if (Math.abs(dy) > 6) {
        moved = true;
        if (!pop) pop = dialPopup(dial);
      }
      const exact = dy / DIAL_STEP_PX;
      let target = startV + Math.floor(exact);
      let frac = exact - Math.floor(exact);
      if (target < 0) { target = 0; frac = 0; } // nothing below "נוכח"
      if (target !== shown) {
        const steps = Math.abs(target - shown);
        shown = target;
        input.value = String(shown);
        for (let k = 0; k < Math.min(steps, 3); k++) setTimeout(() => haptic(10), k * 35);
        onChange();
        paint();
      }
      pop?.update(shown, startV, frac);
    };
    const end = (): void => {
      clearTimeout(popTimer);
      pop?.remove();
      pop = null;
      dial.removeEventListener('pointermove', move);
      dial.removeEventListener('pointerup', end);
      dial.removeEventListener('pointercancel', end);
      dial.classList.remove('turning');
      if (!moved && Date.now() - startT < 400) {
        // a tap: type the number
        input.readOnly = false;
        input.hidden = false;
        dial.querySelector<HTMLElement>('.qty-present-label')!.hidden = true;
        input.focus();
        input.select();
        return;
      }
      if (shown !== startV) input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    dial.addEventListener('pointermove', move);
    dial.addEventListener('pointerup', end);
    dial.addEventListener('pointercancel', end);
  });
}

function syncQtyDisplay(row: HTMLElement): void {
  const qtyInput = row.querySelector<HTMLInputElement>('.sp-qty');
  const label = row.querySelector<HTMLElement>('.qty-present-label');
  if (!qtyInput || !label) return;
  const isPresent = (parseInt(qtyInput.value, 10) || 0) === 0;
  qtyInput.hidden = isPresent;
  label.hidden = !isPresent;
}

/** How many distinct species have an actual name filled in so far — shown
 * as a running count next to the "מיני הציפור" label, since on a long
 * outing with several species logged it's otherwise easy to lose track of
 * how many you've already entered without scrolling the whole list. */
function updateSpeciesCountBadge(): void {
  const badge = container.querySelector<HTMLElement>('#species-count-badge');
  if (!badge) return;
  const count = Array.from(container.querySelectorAll<HTMLInputElement>('#species-rows .sp-entry .sp-input'))
    .filter((i) => i.value.trim()).length;
  badge.textContent = count ? `· ${count} מינים` : '';
}

export function init(el: HTMLElement): void {
  container = el;
  let listsRefresh: ReturnType<typeof setTimeout> | null = null;
  onDataChanged(() => {
    if (listsRefresh) clearTimeout(listsRefresh);
    listsRefresh = setTimeout(() => { listsRefresh = null; void refreshSuggestionLists(); }, 500);
  });
  window.addEventListener('birds:region-changed', () => void (async () => {
    // a new observation that still has its starting tags switches to the other region's ones
    const before = startingTags;
    await refreshSuggestionLists();
    await loadStartingTags();
    if (!editId && sameSet(selectedTags, before)) { selectedTags = new Set(startingTags); renderTagPicker(); }
  })());
  container.innerHTML = `
    <div class="form-head">
      <button type="button" class="btn btn-sm" id="back-btn">→ חזרה</button>
      <h2 id="form-title">תצפית חדשה</h2>
    </div>
    <form id="obs-form" autocomplete="off">
      <div class="form-header-card">
        <div class="field-frame">
          <div class="field field-datetime-compact">
            <label for="f-datetime">תאריך ושעה</label>
            <div class="datetime-inline">
              ${icon('clock')}
              <input type="datetime-local" id="f-datetime" required>
            </div>
          </div>
        </div>

        <div class="field-frame">
          <div class="field-row location-row">
            <div class="field field-location-prominent">
              <label for="f-location">מיקום התצפית</label>
              <div class="combo with-arrow">
                <input type="text" id="f-location" required>
                <button type="button" class="combo-toggle" title="פתיחת הרשימה" aria-label="פתיחת הרשימה">▾</button>
                <div class="combo-list" id="location-list" hidden></div>
              </div>
            </div>
            <button type="button" class="btn btn-icon location-pin-btn" id="pick-map-btn" title="בחירת מיקום על המפה" aria-label="בחירת מיקום על המפה">${icon('pin')}</button>
          </div>
          <span class="hint" id="gps-status"></span>
        </div>

        <label class="notif-toggle-row track-toggle-row" id="track-toggle-row" hidden>
          <span>הקלטת מסלול GPS לתצפית זו</span>
          <input type="checkbox" id="track-toggle">
        </label>
        <div class="track-status" id="track-status" hidden>
          <span class="track-dot"></span>
          <span>מקליט מסלול GPS · <span id="track-timer">00:00</span> · <span id="track-distance">0 מ'</span></span>
        </div>
        <div class="track-gps-warning" id="track-gps-warning" hidden>${icon('alert')} <span id="track-gps-warning-text"></span></div>
        <div class="track-live-map" id="track-live-map" hidden></div>

        <div class="field-frame">
          <div class="field-row two-up">
            <div class="bulk-select" id="tags-select">
              <button type="button" class="bulk-select-btn wrap-chips" id="tags-select-btn" aria-expanded="false">
                <span class="select-chips" id="tags-select-label"><span class="select-placeholder">תגיות</span></span><span class="bulk-select-caret">▾</span>
              </button>
              <div class="bulk-select-menu" id="tags-select-menu" hidden>
                <div id="tag-checks"></div>
                <div class="tag-quick-add">
                  <input type="text" id="f-tag-new" placeholder="תגית חדשה..." aria-label="הוספת תגית חדשה">
                  <button type="button" class="btn btn-sm" id="f-tag-add">${icon('plus')} הוספה</button>
                </div>
              </div>
            </div>
            <div class="bulk-select" id="observers-select">
              <button type="button" class="bulk-select-btn wrap-chips" id="observers-select-btn" aria-expanded="false">
                <span class="select-chips" id="observers-select-label"><span class="select-placeholder">צופים</span></span><span class="bulk-select-caret">▾</span>
              </button>
              <div class="bulk-select-menu" id="observers-select-menu" hidden>
                <div id="observer-checks"></div>
                <div class="tag-quick-add">
                  <input type="text" id="f-observer-new" placeholder="שם צופה חדש..." aria-label="הוספת צופה חדש">
                  <button type="button" class="btn btn-sm" id="f-observer-add">${icon('plus')} הוספה</button>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="field">
          <button type="button" class="btn btn-block series-link-btn" id="series-link-btn">
            ${icon('target')} <span id="series-link-label">קישור למעקב (קינון / נדידה...)</span>
          </button>
        </div>
      </div>

      <div class="field-frame species-frame">
        <div class="field">
          <label>מיני הציפור <span id="species-count-badge" class="species-count-badge"></span></label>
          <div id="species-rows"></div>
          <div class="species-row-actions">
            <button type="button" class="btn btn-sm" id="add-species-row">${icon('plus')} הוספת מין</button>
            <button type="button" class="btn btn-icon voice-dictate-btn" id="voice-dictate-btn" title="הכתבת תצפית בקול" aria-label="הכתבת תצפית בקול">${icon('mic')}</button>
          </div>
          <div class="track-status voice-status" id="voice-status" hidden>
            <span class="track-dot"></span>
            <span id="voice-interim">מקשיב...</span>
          </div>
        </div>
      </div>

      <div class="field-frame">
        <div class="field">
          <label for="f-notes">הערות כלליות</label>
          <textarea id="f-notes"></textarea>
        </div>
      </div>

      <div class="field-frame">
        <div class="field">
          <label for="f-media-link">קישור לתמונות/סרטונים בענן</label>
          <input type="url" id="f-media-link">
        </div>
      </div>

      <button type="submit" class="btn btn-primary btn-block" id="save-btn">${icon('save')} שמירת התצפית</button>
      <button type="button" class="btn btn-block btn-delete-obs" id="delete-obs-btn">${icon('trash')} מחיקת התצפית</button>
    </form>
  `;

  wireDropdown(qs<HTMLButtonElement>(container, '#tags-select-btn'), qs(container, '#tags-select-menu'));
  wireDropdown(qs<HTMLButtonElement>(container, '#observers-select-btn'), qs(container, '#observers-select-menu'));
  qs(container, '#tag-checks').addEventListener('change', (e) => onTagCheckChange(e));
  qs(container, '#f-tag-add').addEventListener('click', () => void onQuickAddTag());
  input(container, '#f-tag-new').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void onQuickAddTag(); } });
  qs(container, '#observer-checks').addEventListener('change', (e) => onObserverCheckChange(e));
  qs(container, '#f-observer-add').addEventListener('click', () => void onQuickAddObserver());
  input(container, '#f-observer-new').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void onQuickAddObserver(); } });
  wireCombo(input(container, '#f-location'), qs(container, '#location-list'), () => locationSuggestions, {
    onSelect: (name) => applyLocationName(name),
    onToggle: () => void openLocationSheet(),
  });
  input(container, '#f-location').addEventListener('input', (e) => applyLocationName((e.target as HTMLInputElement).value));
  qs(container, '#pick-map-btn').addEventListener('click', () => void openPicker());
  qs(container, '#series-link-btn').addEventListener('click', () => void openSeriesPicker());
  input(container, '#f-datetime').addEventListener('change', () => void renderSeriesButton());
  qs(container, '#add-species-row').addEventListener('click', () => {
    const emptyInput = Array.from(container.querySelectorAll<HTMLInputElement>('#species-rows .sp-input'))
      .find((i) => !i.value.trim());
    if (emptyInput) {
      emptyInput.scrollIntoView({ block: 'center', behavior: 'smooth' });
      emptyInput.focus();
      toast('יש כבר שורת מין ריקה — מלאו אותה קודם');
      return;
    }
    addSpeciesRow({ species: '', quantity: 0 }, true);
  });
  qs(container, '#back-btn').addEventListener('click', () => { pauseTrackForNavigation(); stopDictation(); goBack(); });
  qs(container, '#voice-dictate-btn').addEventListener('click', () => onVoiceDictateClick());
  qs<HTMLInputElement>(container, '#track-toggle').addEventListener('change', (e) => {
    if ((e.target as HTMLInputElement).checked) beginTrack();
    else stashTrack();
  });
  qs<HTMLFormElement>(container, '#obs-form').addEventListener('submit', (e) => void onSave(e));
  qs(container, '#delete-obs-btn').addEventListener('click', () => void onDeleteObservation());
  // Delegated: covers every text/date/textarea field and the tags/observers
  // checklists in one place, so a crash mid-edit never loses more than the
  // debounce window (see scheduleDraftSave) — plus explicit calls at a few
  // structural spots (add/remove species row, quick-add tag/observer) that
  // don't fire a native input/change event on the form itself.
  qs<HTMLFormElement>(container, '#obs-form').addEventListener('input', () => scheduleDraftSave());
  qs<HTMLFormElement>(container, '#obs-form').addEventListener('change', () => scheduleDraftSave());
}

/** Called by the router right before navigating away from this view by any
 * path other than the back button or a successful save (tab bar, browser
 * back, overflow menu) — otherwise a recording started for an abandoned new
 * observation would keep the GPS watch running forever in the background. */
export function deactivate(): void {
  pauseTrackForNavigation();
  stopDictation();
}

/* ---------- voice dictation (speak a whole observation instead of typing) ---------- */

/** Each tap listens for exactly this long, then auto-stops — a fixed,
 * predictable window instead of relying on the browser's own (inconsistent
 * across devices) silence-detection cutoff. */
const VOICE_DICTATE_MS = 5000;
let voiceDictateAutoStop: ReturnType<typeof setTimeout> | null = null;

function onVoiceDictateClick(): void {
  if (isDictating()) { stopDictation(); return; }
  if (!isVoiceDictationSupported()) {
    toast('הדפדפן הזה לא תומך בהכתבה קולית — נסו דפדפן Chrome, ורק כשיש חיבור אינטרנט (ההכתבה אינה עובדת אופליין)', true, 6000);
    return;
  }
  const btn = qs<HTMLButtonElement>(container, '#voice-dictate-btn');
  const status = qs(container, '#voice-status');
  const interim = qs(container, '#voice-interim');
  haptic(15);
  btn.classList.add('recording');
  btn.title = 'הפסקת הקלטה';
  btn.setAttribute('aria-label', 'הפסקת הקלטה');
  status.hidden = false;
  interim.textContent = 'מקשיב...';

  startDictation({
    onInterim: (text) => { interim.textContent = text; },
    onFinal: (text) => {
      interim.textContent = text;
      applyVoiceResult(parseObservationVoice(text, speciesCache, locationSuggestions));
    },
    onError: (msg) => toast(msg, true, 5000),
    onEnd: () => {
      if (voiceDictateAutoStop) { clearTimeout(voiceDictateAutoStop); voiceDictateAutoStop = null; }
      haptic(15);
      btn.classList.remove('recording');
      btn.title = 'הכתבת תצפית בקול';
      btn.setAttribute('aria-label', 'הכתבת תצפית בקול');
      status.hidden = true;
    },
  }, { continuous: true });
  voiceDictateAutoStop = setTimeout(() => { if (isDictating()) stopDictation(); }, VOICE_DICTATE_MS);
}

/** Drops a dictated species+quantity into the form the same way whether it
 * came from an exact match or from a pick off the fuzzy-match picker below. */
function fillVoiceSpecies(species: string, quantity: number): void {
  const rows = Array.from(container.querySelectorAll<HTMLElement>('#species-rows .sp-entry'));
  // A species already present in another row is a repeat mention (or a
  // dictation quirk re-processing the same phrase) rather than a second
  // bird — fold the count into the existing row instead of adding a
  // duplicate one.
  const existingRow = rows.find((r) => r.querySelector<HTMLInputElement>('.sp-input')!.value.trim() === species);
  if (existingRow) {
    const qtyInput = existingRow.querySelector<HTMLInputElement>('.sp-qty')!;
    qtyInput.value = String(Math.max(1, parseInt(qtyInput.value, 10) || 1) + quantity);
    syncQtyDisplay(existingRow);
  } else {
    const emptyRow = rows.find((r) => !r.querySelector<HTMLInputElement>('.sp-input')!.value.trim());
    if (emptyRow) {
      emptyRow.querySelector<HTMLInputElement>('.sp-input')!.value = species;
      emptyRow.querySelector<HTMLInputElement>('.sp-qty')!.value = String(quantity);
      syncQtyDisplay(emptyRow);
    } else {
      addSpeciesRow({ species, quantity }, false);
    }
  }
  updateSpeciesCountBadge();
}

/** The dictated phrase landed close to a known species but not exactly on
 * one (a speech-recognition slip, e.g. "חיווי נחשים" said for the listed
 * "חיוויאי הנחשים") — let the user pick the real one from what's close,
 * instead of just leaving it unmatched in the notes. */
function openVoiceSpeciesPicker(candidates: string[], quantity: number): void {
  const wrap = document.createElement('div');
  wrap.className = 'voice-species-picker';
  wrap.innerHTML = `
    <h3>${icon('mic')} איזה מין התכוונתם?</h3>
    <p class="hint">ההכתבה לא תאמה מין ידוע בדיוק — בחרו את הקרוב ביותר, או התעלמו (התמלול המלא נשמר בהערות).</p>
    <div class="voice-species-picker-list">
      ${candidates.map((c) => `<button type="button" class="voice-species-picker-item" data-name="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join('')}
    </div>
    <div class="modal-actions">
      <button type="button" class="btn" id="voice-species-picker-skip">אף אחד מהם</button>
    </div>
  `;
  const close = showModal(wrap);
  wrap.querySelectorAll<HTMLButtonElement>('.voice-species-picker-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.name!;
      close();
      fillVoiceSpecies(name, quantity);
      toast(`נבחר: ${quantity} × ${name}`, false, 4000);
    });
  });
  wrap.querySelector('#voice-species-picker-skip')!.addEventListener('click', close);
}

/** Fills in whatever the dictated sentence could confidently be matched to
 * (a known species name, a number, a known location) and always keeps the
 * full transcript in the notes — so an unrecognized species/location name
 * is never silently dropped, just left as free text for manual cleanup. */
function applyVoiceResult(result: ReturnType<typeof parseObservationVoice>): void {
  let pickerOpened = false;
  if (result.species) {
    fillVoiceSpecies(result.species, result.quantity);
  } else if (result.speciesSuggestions?.length) {
    openVoiceSpeciesPicker(result.speciesSuggestions, result.quantity);
    pickerOpened = true;
  }
  if (result.locationName) {
    input(container, '#f-location').value = result.locationName;
    applyLocationName(result.locationName);
  }
  const notesEl = qs<HTMLTextAreaElement>(container, '#f-notes');
  notesEl.value = notesEl.value.trim() ? `${notesEl.value}\n${result.notes}` : result.notes;

  // The picker modal itself already tells the user their species wasn't
  // recognized exactly — a toast underneath it saying the same thing would
  // just be noise competing with the modal for attention.
  if (pickerOpened) return;
  const parts: string[] = [];
  if (result.species) parts.push(`${result.quantity} × ${result.species}`);
  if (result.locationName) parts.push(`מיקום: ${result.locationName}`);
  toast(
    parts.length ? `זוהה מההכתבה: ${parts.join(' · ')} — בדקו לפני שמירה` : 'לא זוהה מין/מיקום ידוע בהכתבה — הטקסט נוסף להערות',
    false,
    5000,
  );
}

/* ---------- GPS track recording (new observations only; opt-in via the toggle) ---------- */

/** A recording the user toggled off mid-form, kept in memory (not yet saved
 * to the DB) so it can still be attached once the observation itself is
 * saved — turning the toggle off is "pause and keep what I have", not
 * "discard". Toggling back on starts a fresh recording, replacing this. */
let pendingTrack: Omit<ObservationTrack, 'id' | 'updatedAt'> | null = null;
/** True once the track toggle has been switched on at least once this form
 * session (reset on resetForm()/loadForEdit()) — lets stopAndSaveTrack()
 * tell "the toggle was never turned on" (nothing to report) apart from "it
 * was turned on but ended up with fewer than 2 points" (buildTrack silently
 * discards those — worth telling the user about, since a route that never
 * saved otherwise looks identical to one that was simply never started). */
let trackEngagedThisSession = false;
/** Live while a recording is in progress — lets the warning banner below
 * react to `watchPosition` errors as they happen, instead of the toggle
 * silently looking like it's working (timer ticking, "מקליט" showing) right
 * up until save time, when a session that never captured a real fix quietly
 * produces no track at all. */
let trackErrorUnsub: (() => void) | null = null;
/** Timestamp of the last GPS fix the status panel already flashed for — lets
 * updateTrackTimer() (ticking every second) tell "a fresh point just landed"
 * apart from "still the same point as a second ago", so the flash is a real
 * live heartbeat tied to GPS actually working, not a decorative loop that'd
 * keep animating through a stall the same as when it's healthy. */
let lastFlashedPointT = 0;
/** The small live-following map shown while recording — created lazily on
 * the first beginTrack() of the form session and torn down in
 * stopTrackTimer() (covers pause, discard, and save alike, since all three
 * route through it), rather than kept alive across a whole edit session, so
 * a second recording starts with a clean Leaflet instance instead of
 * stacking tile layers on a stale one. */
let liveTrackMap: LiveTrackMap | null = null;

/** Messages shown for each `GeolocationPositionError.code` — see
 * https://developer.mozilla.org/docs/Web/API/GeolocationPositionError. */
const GPS_ERROR_MESSAGES: Record<number, string> = {
  1: 'אין הרשאת מיקום — יש לאשר גישה למיקום בהגדרות הדפדפן/המכשיר כדי שהמסלול יתועד',
  2: 'לא ניתן לקבל מיקום כרגע — ודאו שה-GPS פעיל במכשיר',
  3: 'מחפש אות GPS... אם זה נמשך, נסו לצאת לאזור פתוח יותר',
};

/** Some devices/browsers grant only "approximate" location (Android's
 * coarse-location permission tier) — combined with the high-accuracy request
 * this module makes, `watchPosition` can then just hang forever: no fix ever
 * arrives, but no error fires either, since as far as the browser's concerned
 * nothing has technically failed. That leaves the recording looking
 * completely normal (dot pulsing, timer ticking) while silently capturing
 * nothing, discovered only once the save-time "GPS-מסלול not saved" toast
 * appears. Shown once no fix has landed within this long after starting, so
 * there's at least a chance to fix it (switch to precise location) mid-walk
 * instead of finding out only at the end. */
const STALL_WARNING_MS = 20000;
const STALL_WARNING_TEXT = 'לא מתקבלת נקודת מיקום כבר זמן מה — ודאו שהרשאת המיקום של האפליקציה מוגדרת ל"מדויק"/"Precise" (לא "משוער") ושה-GPS פעיל במכשיר';

function handleTrackGpsError(err: GeolocationPositionError): void {
  const warning = container.querySelector<HTMLElement>('#track-gps-warning');
  const text = container.querySelector<HTMLElement>('#track-gps-warning-text');
  if (!warning || !text) return;
  text.textContent = GPS_ERROR_MESSAGES[err.code] || 'תקלה בקבלת מיקום GPS';
  warning.hidden = false;
}

function beginTrack(): void {
  pendingTrack = null;
  trackEngagedThisSession = true;
  if (existingTrackForEdit && !seededFromExistingTrack) {
    seedFromDraft(existingTrackForEdit.points, new Date(existingTrackForEdit.startedAt).getTime());
    seededFromExistingTrack = true;
  }
  startTracking();
  qs(container, '#track-status').hidden = false;
  qs(container, '#track-gps-warning').hidden = true;
  lastFlashedPointT = 0;
  const mapEl = qs<HTMLElement>(container, '#track-live-map');
  mapEl.hidden = false;
  if (!liveTrackMap) liveTrackMap = createLiveTrackMap(mapEl);
  trackErrorUnsub?.();
  trackErrorUnsub = onTrackError(handleTrackGpsError);
  updateTrackTimer();
  if (trackTimerHandle) clearInterval(trackTimerHandle);
  trackTimerHandle = setInterval(updateTrackTimer, 1000);
}

function updateTrackTimer(): void {
  const totalSec = Math.floor(elapsedMs() / 1000);
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  const timerEl = container.querySelector<HTMLElement>('#track-timer');
  if (timerEl) timerEl.textContent = `${mm}:${ss}`;
  const distEl = container.querySelector<HTMLElement>('#track-distance');
  if (distEl) distEl.textContent = fmtDistance(distanceMetersSoFar());
  liveTrackMap?.update(snapshot()?.points ?? [], reportPins);
  const warning = container.querySelector<HTMLElement>('#track-gps-warning');
  const warningText = container.querySelector<HTMLElement>('#track-gps-warning-text');
  const p = lastPoint();
  if (p) {
    // A real fix has come through — whatever GPS trouble caused an earlier
    // warning (if any) has resolved, so stop showing it.
    if (warning) warning.hidden = true;
    // A genuinely new fix (not just the same one still sitting there from a
    // second ago) — flash the status panel as a live "GPS is actually
    // working" heartbeat, restarting the CSS animation via a reflow since
    // just re-adding an already-present class wouldn't replay it.
    if (p.t !== lastFlashedPointT) {
      lastFlashedPointT = p.t;
      const status = container.querySelector<HTMLElement>('#track-status');
      if (status) {
        status.classList.remove('track-status-flash');
        void status.offsetWidth;
        status.classList.add('track-status-flash');
      }
    }
  } else if (warning && warning.hidden && elapsedMs() >= STALL_WARNING_MS) {
    // No fix yet, and watchPosition hasn't reported an outright error either
    // (that path already shows its own message via handleTrackGpsError) —
    // most likely a device permission granting only approximate/coarse
    // location, which silently stalls a high-accuracy watch instead of
    // failing it outright.
    if (warningText) warningText.textContent = STALL_WARNING_TEXT;
    warning.hidden = false;
  }
}

/** "מחיקת התצפית" — asked twice. A new one (never saved) is dropped with its
 * draft and route; a saved one is deleted (everywhere, with its photos and route). */
async function onDeleteObservation(): Promise<void> {
  const what = editId
    ? 'היא תימחק מהיומן ומכל המכשירים, יחד עם התמונות והמסלול שלה.'
    : 'היא עוד לא נשמרה, ולכן תימחק לגמרי, כולל המינים והמסלול שלה.';
  if (!(await confirmDialog(`למחוק את התצפית? ${what}`, 'מחיקה'))) return;
  if (!(await confirmDialog('בטוח? זה האישור האחרון — התצפית תימחק.', 'כן, למחוק'))) return;
  stopDraftAutosave();
  stopTrackTimer();
  if (isTracking()) stopTracking();
  pendingTrack = null;
  clearDraft(editId || obsId);
  window.dispatchEvent(new Event('birds:drafts-changed'));
  if (editId) await deleteObservation(editId);
  justSaved = true; // leaving now must not save the draft again
  toast('התצפית נמחקה');
  navigate('cards');
}

function stopTrackTimer(): void {
  if (trackTimerHandle) { clearInterval(trackTimerHandle); trackTimerHandle = null; }
  trackErrorUnsub?.();
  trackErrorUnsub = null;
  const status = container.querySelector<HTMLElement>('#track-status');
  if (status) status.hidden = true;
  const warning = container.querySelector<HTMLElement>('#track-gps-warning');
  if (warning) warning.hidden = true;
  liveTrackMap?.destroy();
  liveTrackMap = null;
  const mapEl = container.querySelector<HTMLElement>('#track-live-map');
  if (mapEl) mapEl.hidden = true;
}

/** Turning the toggle off: stop watching GPS but keep whatever was captured
 * so far in memory, ready to be attached when the observation is saved. */
function stashTrack(): void {
  stopTrackTimer();
  if (!isTracking()) return;
  const built = buildTrack(stopTracking());
  pendingTrack = built;
}

/** Leaving without saving — back button, tab switch, browser back. Stops
 * the GPS watch (so it doesn't keep running forever in the background for
 * an observation nobody's looking at) but, unlike an earlier version of
 * this that wiped the draft outright, keeps everything: the track is
 * stashed rather than discarded, and the draft itself is left in place
 * (flushed one last time first, in case a field edit was still sitting in
 * scheduleDraftSave()'s debounce window) so the Home screen's resume
 * banner picks it back up exactly where it was left, instead of a mid-walk
 * tab switch silently costing the whole in-progress observation. */
function pauseTrackForNavigation(): void {
  // A successful save already finalized everything (observation, track, and
  // clearing the draft) moments ago — this only fires because that save's
  // own navigate('cards') triggers the exact same router hook leaving the
  // form any other way does, and persisting here would just resurrect the
  // draft right after it was correctly cleared.
  if (justSaved) return;
  if (draftSaveDebounce) { clearTimeout(draftSaveDebounce); draftSaveDebounce = null; }
  stashTrack();
  persistDraft();
  stopDraftAutosave();
}

/* ---------- draft auto-save (survives the OS reloading/killing the app mid-session) ---------- */

function collectDraftEntries(): { species: string; quantity: number; note?: string }[] {
  const rowEls = Array.from(container.querySelectorAll<HTMLElement>('#species-rows .sp-entry'));
  return rowEls
    .map((row) => {
      const species = row.querySelector<HTMLInputElement>('.sp-input')!.value.trim();
      // 0 = still "נוכח" — kept as-is so a restored draft doesn't come back as "1".
      const quantity = Math.max(0, parseInt(row.querySelector<HTMLInputElement>('.sp-qty')!.value, 10) || 0);
      const note = row.querySelector<HTMLInputElement>('.sp-note')!.value.trim();
      return note ? { species, quantity, note } : { species, quantity };
    })
    .filter((e) => e.species);
}

function persistDraft(): void {
  const snap = snapshot();
  const track = snap
    ? { points: snap.points, startedAt: snap.startedAt, reportPins }
    : pendingTrack
      ? { points: pendingTrack.points, startedAt: new Date(pendingTrack.startedAt).getTime(), reportPins }
      : null;
  const draft: ObservationDraft = {
    id: editId || obsId,
    savedAt: new Date().toISOString(),
    ...(editId ? { editId } : {}),
    fields: {
      dateTime: input(container, '#f-datetime').value,
      tags: [...selectedTags],
      observers: [...selectedObservers],
      location: input(container, '#f-location').value,
      lat: currentLat,
      lng: currentLng,
      coordsLocked,
      notes: qs<HTMLTextAreaElement>(container, '#f-notes').value,
      mediaLink: input(container, '#f-media-link').value,
      entries: collectDraftEntries(),
      ...(linkedSeriesId ? { seriesId: linkedSeriesId } : {}),
    },
    track,
  };
  saveDraft(draft);
}

function startDraftAutosave(): void {
  stopDraftAutosave();
  // The interval is just a backstop for things that don't fire input/change
  // (GPS points arriving passively while recording) — every actual field
  // edit is saved immediately (debounced) via scheduleDraftSave() below, so
  // a crash/reload never loses more than a fraction of a second of typing.
  draftInterval = setInterval(persistDraft, 2000);
}

function stopDraftAutosave(): void {
  if (draftInterval) { clearInterval(draftInterval); draftInterval = null; }
  if (draftSaveDebounce) { clearTimeout(draftSaveDebounce); draftSaveDebounce = null; }
}

/** Debounced immediate save, triggered by field edits (as opposed to the
 * interval above, which only catches passively-arriving GPS points). */
function scheduleDraftSave(): void {
  if (draftSaveDebounce) clearTimeout(draftSaveDebounce);
  draftSaveDebounce = setTimeout(() => { draftSaveDebounce = null; persistDraft(); }, 400);
}

/** Restores a previously auto-saved in-progress observation — fields plus
 * whatever GPS track had been captured — and, if there was any track data,
 * resumes recording onto it right away (rather than leaving the user to
 * remember to flip the toggle back on themselves). */
function resumeFromDraft(id: string): void {
  const draft = loadDraft(id);
  if (!draft) return;
  // Keep working within this same draft's storage slot rather than the
  // fresh random id resetForm() just generated — otherwise every autosave
  // from here on would start a brand new (empty-looking) draft alongside
  // this one instead of updating it. Edits already use the real
  // observation's own id (set by loadForEdit()), so this only matters for
  // a brand-new observation's draft.
  if (!draft.editId) obsId = draft.id;
  input(container, '#f-datetime').value = draft.fields.dateTime;
  selectedTags = new Set(draft.fields.tags ?? []);
  renderTagPicker();
  selectedObservers = new Set(draft.fields.observers ?? []);
  renderObserverPicker();
  input(container, '#f-location').value = draft.fields.location;
  currentLat = draft.fields.lat;
  currentLng = draft.fields.lng;
  coordsLocked = draft.fields.coordsLocked;
  updateLocationPinUI();
  qs<HTMLTextAreaElement>(container, '#f-notes').value = draft.fields.notes;
  input(container, '#f-media-link').value = draft.fields.mediaLink ?? '';
  setEntries(draft.fields.entries.length ? draft.fields.entries : [{ species: '', quantity: 0 }]);
  linkedSeriesId = draft.fields.seriesId || null;
  void renderSeriesButton();
  if (draft.track && draft.track.points.length) {
    seedFromDraft(draft.track.points, draft.track.startedAt);
    reportPins = [...(draft.track.reportPins ?? [])];
    seededFromExistingTrack = true; // the draft already carries any pre-existing track's history — don't let beginTrack() re-seed and clobber it
    qs<HTMLInputElement>(container, '#track-toggle').checked = true;
    beginTrack();
  }
  toast('התצפית שלא נשמרה שוחזרה ✓');
}

function buildTrack(result: { points: ObservationTrack['points']; segments: ObservationTrack['segments']; startedAt: number; endedAt: number; distanceMeters: number }): Omit<ObservationTrack, 'id' | 'updatedAt'> | null {
  if (result.points.length < 2) return null;
  return {
    points: result.points,
    segments: result.segments,
    startedAt: new Date(result.startedAt).toISOString(),
    endedAt: new Date(result.endedAt).toISOString(),
    durationMs: result.endedAt - result.startedAt,
    distanceMeters: result.distanceMeters,
    reportPins: reportPins.length ? reportPins : undefined,
    previewImage: renderTrackPreview(result.segments, reportPins) ?? undefined,
  };
}

/** Finalizes whichever track exists (still actively recording, or already
 * stashed by toggling off earlier) and persists it keyed by the just-saved
 * observation's id. Returns 'saved', 'not-started' (the toggle was never
 * turned on — nothing to report), or 'insufficient-points' (the toggle WAS
 * on, but buildTrack ended up with fewer than 2 fixes — e.g. a very brief
 * recording, or a weak GPS signal that only ever managed a single fix — and
 * silently discarded it) so the caller can tell the user when a route they
 * thought was being recorded didn't actually save. */
async function stopAndSaveTrack(id: string): Promise<'saved' | 'not-started' | 'insufficient-points'> {
  stopTrackTimer();
  const finalTrack = isTracking() ? buildTrack(stopTracking()) : pendingTrack;
  const engaged = trackEngagedThisSession;
  pendingTrack = null;
  if (!finalTrack) return engaged ? 'insufficient-points' : 'not-started';
  await saveTrack({ ...finalTrack, id, updatedAt: '' });
  return 'saved';
}

/** The recording notification's "סגירת התצפית" (birds://save-form): saves the
 * observation in the form — the one on screen, or the newest unsaved one. */
export function saveFromNotification(): void {
  const view = container?.closest('.view') as HTMLElement | null;
  const form = container?.querySelector<HTMLFormElement>('#obs-form');
  if (form && view && !view.hidden) { form.requestSubmit(); return; }
  const draft = listDrafts()[0];
  if (!draft) return;
  navigate('form', draft.editId ? { editId: draft.editId, resumeDraft: true, resumeDraftId: draft.id } : { resumeDraft: true, resumeDraftId: draft.id });
  // once the draft is back in the form
  setTimeout(() => container.querySelector<HTMLFormElement>('#obs-form')?.requestSubmit(), 1200);
}

export function setParams(params: ViewParams): void {
  editId = params?.editId || null;
  prefillSpecies = params?.species || null;
  prefillCoords = (params?.lat != null && params?.lng != null) ? { lat: params.lat, lng: params.lng } : null;
  prefillLocationName = params?.locationName || null;
  prefillDate = params?.date || null;
  prefillEntries = params?.prefillEntries?.length ? params.prefillEntries : null;
  prefillTags = params?.prefillTags?.length ? params.prefillTags : null;
  prefillNotes = params?.prefillNotes || null;
  prefillMediaId = params?.prefillMediaId || null;
  prefillSeriesId = params?.prefillSeriesId || null;
  resumeDraftRequested = params?.resumeDraft || false;
  resumeDraftId = params?.resumeDraftId || null;
}

/** Species and location suggestion lists — reloaded on every data change
 * (not only when the form opens), so a form opened before the data was
 * available (app start, a sync still downloading) doesn't keep empty lists
 * that leave the location picker blank and reject every species typed. */
async function refreshSuggestionLists(): Promise<void> {
  // Any known species is accepted (an old Israeli observation still opens
  // fine while Tanzania is active), but suggestions come from the active list.
  speciesCache = await listAllKnownSpecies();
  const regionList = await listRegionSpecies();
  const all = await listObservations();
  const seen = new Set<string>();
  for (const o of regionObservations(all)) for (const name of speciesNames(o)) seen.add(name);
  seenSpeciesCache = regionList.filter((s) => seen.has(s));
  // in Tanzania, the northern circuit's common species come right after the ones already seen there
  const common = (s: string): boolean => !!packSpecies(s)?.northern;
  const rest = regionList.filter((s) => !seen.has(s));
  speciesSuggestOrder = [...seenSpeciesCache, ...rest.filter(common), ...rest.filter((s) => !common(s))];
  availableTags = await listTagRows();
  availableObservers = await listObserverRows();
  const savedLocationRows = await listLocationRows();
  savedLocations = new Map(savedLocationRows.map((l) => [l.name, l]));
  // `all` is already newest-first by observation date, so de-duping by first
  // occurrence surfaces each location in order of its most recent use.
  // Saved locations never yet used in an observation have no "last used"
  // date, so they're appended alphabetically at the end.
  const usedByRecency: string[] = [];
  const used = new Set<string>();
  for (const o of all) {
    if (o.locationName && !used.has(o.locationName)) { used.add(o.locationName); usedByRecency.push(o.locationName); }
  }
  const neverUsed = savedLocationRows.map((l) => l.name).filter((n) => !used.has(n)).sort((a, b) => a.localeCompare(b, 'he'));
  locationSuggestions = [...usedByRecency, ...neverUsed];
}

export async function activate(): Promise<void> {
  await refreshSuggestionLists();

  if (editId) {
    await loadForEdit(editId);
    if (resumeDraftRequested) resumeFromDraft(editId);
    resumeDraftRequested = false;
    return;
  }

  await ensureDefaultTag();
  await loadStartingTags();
  // A resumed draft locates (if it still needs to) only after it's restored —
  // otherwise this fix would race the draft's own point and location name.
  const resuming = resumeDraftRequested && !!resumeDraftId;
  resetForm(!prefillCoords && !resuming);
  if (prefillEntries) setEntries(prefillEntries);
  else if (prefillSpecies) setEntries([{ species: prefillSpecies, quantity: 0 }]);
  if (prefillCoords) {
    currentLat = prefillCoords.lat;
    currentLng = prefillCoords.lng;
  }
  if (prefillLocationName) input(container, '#f-location').value = prefillLocationName;
  applyLocationName(input(container, '#f-location').value);
  if (prefillCoords) qs(container, '#gps-status').textContent = '(נבחר על המפה)';
  if (prefillDate) {
    const [y, m, d] = prefillDate.split('-').map(Number);
    const now = new Date();
    input(container, '#f-datetime').value = toLocalInputValue(new Date(y!, m! - 1, d!, now.getHours(), now.getMinutes()));
  }
  if (prefillTags) {
    const known = new Set(availableTags.map((t) => t.name));
    selectedTags = new Set(prefillTags.filter((t) => known.has(t)));
    renderTagPicker();
  }
  if (prefillNotes) qs<HTMLTextAreaElement>(container, '#f-notes').value = prefillNotes;
  if (prefillMediaId) await attachPrefillMedia(prefillMediaId);
  if (prefillSeriesId) {
    linkedSeriesId = prefillSeriesId;
    await renderSeriesButton();
  }
  prefillSpecies = null;
  prefillCoords = null;
  prefillLocationName = null;
  prefillDate = null;
  prefillEntries = null;
  prefillTags = null;
  prefillNotes = null;
  prefillMediaId = null;
  prefillSeriesId = null;

  if (resuming) {
    resumeFromDraft(resumeDraftId!);
    if (currentLat == null || coordsLocked) autoFillGps();
    else qs(container, '#gps-status').textContent = '';
  }
  resumeDraftRequested = false;
}

/** Claims an "orphan" Gallery photo (not yet attached to any observation)
 * for this brand-new draft and attaches it as the first species row's
 * photo — used by the Gallery's "תצפית חדשה" action, the mirror of
 * pickFromGallery() but starting from the photo side instead of the form. */
async function attachPrefillMedia(mediaId: string): Promise<void> {
  const media = await getMedia(mediaId);
  if (!media || media.obsId) return; // gone, or already claimed elsewhere
  await saveMedia({ ...media, obsId });
  const row = container.querySelector<HTMLElement>('#species-rows .sp-entry');
  if (!row) return;
  rowImages.get(row)!.kept.push({ localId: media.id, name: media.name });
  await renderRowThumbs(row);
  scheduleDraftSave();
}

/** The tags a new observation starts with: "כללי", or in Tanzania "חו״ל" and "טנזניה". */
let startingTags: string[] = [];
async function loadStartingTags(): Promise<void> {
  if (activeRegion() === 'tz') {
    startingTags = await ensureTanzaniaTags();
    availableTags = await listTagRows();
  } else {
    startingTags = availableTags.some((t) => t.name === DEFAULT_TAG_NAME) ? [DEFAULT_TAG_NAME] : [];
  }
}
const sameSet = (a: Set<string>, b: string[]): boolean => a.size === b.length && b.every((x) => a.has(x));

/** Creates the default "כללי" tag once per household, if it doesn't exist
 * yet — never overwrites an existing one (so a user who recolors/renames it
 * isn't fought on every new observation). */
async function ensureDefaultTag(): Promise<void> {
  if (availableTags.some((t) => t.name === DEFAULT_TAG_NAME)) return;
  await addTag(DEFAULT_TAG_NAME, DEFAULT_TAG_COLORS[0]!, 'tagGeneric');
  availableTags = await listTagRows();
}

function resetForm(locate = true): void {
  editId = null;
  obsId = crypto.randomUUID();
  justSaved = false;
  qs<HTMLFormElement>(container, '#obs-form').reset();
  input(container, '#f-datetime').value = toLocalInputValue();
  setEntries([{ species: '', quantity: 0 }]);
  qs(container, '#form-title').textContent = 'תצפית חדשה';
  qs(container, '#save-btn').innerHTML = `${icon('save')} שמירת התצפית`;
  selectedTags = new Set(startingTags);
  renderTagPicker();
  selectedObservers = new Set();
  renderObserverPicker();
  linkedSeriesId = null;
  void renderSeriesButton();
  currentLat = null;
  currentLng = null;
  coordsLocked = false;
  updateLocationPinUI();
  if (locate) autoFillGps();
  pendingTrack = null;
  trackEngagedThisSession = false;
  existingTrackForEdit = null;
  seededFromExistingTrack = false;
  reportPins = [];
  stopTrackTimer();
  qs(container, '#track-toggle-row').hidden = false;
  // A brand-new observation opened normally (not from tapping a specific
  // point on the map, which places a pin for a location being looked at
  // rather than a walk in progress) starts GPS track recording right away —
  // birding sessions are usually "walk first, log species as you go", so
  // requiring a manual tap to turn it on every single time just meant it
  // was forgotten more often than not. Skipped when a draft is about to be
  // resumed (resumeFromDraft() below starts it instead, seeded from the
  // draft's own already-recorded points) — otherwise this starts a brand
  // new empty session first, and seedFromDraft() then silently no-ops
  // because a recording is already active, discarding the whole in-progress
  // route the draft was trying to restore.
  const autoStartTrack = locate && !resumeDraftRequested;
  qs<HTMLInputElement>(container, '#track-toggle').checked = autoStartTrack;
  if (autoStartTrack) beginTrack();
  startDraftAutosave();
}

async function loadForEdit(id: string): Promise<void> {
  const obs = await getObservation(id);
  if (!obs) { resetForm(); return; }
  obsId = id;
  justSaved = false;
  pendingTrack = null;
  trackEngagedThisSession = false;
  seededFromExistingTrack = false;
  existingTrackForEdit = (await getTrack(id)) ?? null;
  // Continuing a recording on an existing track keeps its prior pins and
  // just appends new ones from this session (see buildTrack()).
  reportPins = existingTrackForEdit?.reportPins ? [...existingTrackForEdit.reportPins] : [];
  stopTrackTimer();
  qs<HTMLInputElement>(container, '#track-toggle').checked = false;
  qs(container, '#track-toggle-row').hidden = false;
  startDraftAutosave();
  qs(container, '#form-title').textContent = 'עריכת תצפית';
  qs(container, '#save-btn').innerHTML = `${icon('save')} עדכון התצפית`;
  input(container, '#f-datetime').value = toLocalInputValue(new Date(obs.dateTime));
  input(container, '#f-location').value = obs.locationName || '';
  selectedTags = new Set(obs.tags?.length ? obs.tags : (obs.project ? [obs.project] : []));
  renderTagPicker();
  currentLat = obs.lat ?? null;
  currentLng = obs.lng ?? null;
  coordsLocked = false;
  applyLocationName(obs.locationName || '');
  const entries = entriesOf(obs);
  // legacy top-level images fold into the first entry for editing
  const withLegacy = entries.map((e, i) =>
    i === 0 && obs.images?.length ? { ...e, images: [...entryImages(e), ...obs.images] } : e);
  setEntries(withLegacy.length ? withLegacy : [{ species: '', quantity: 0 }]);
  qs<HTMLTextAreaElement>(container, '#f-notes').value = obs.notes || '';
  input(container, '#f-media-link').value = obs.mediaLink || '';
  selectedObservers = new Set(obs.observers ?? []);
  renderObserverPicker();
  linkedSeriesId = obs.seriesId || null;
  await renderSeriesButton();
}

/* ---------- series ("מעקב") linking ---------- */

/** Updates the link button's label to reflect the current linked series (if
 * any), with its day-counter computed against this form's own date field —
 * not "now" — so editing an old observation shows what day of the series it
 * actually was, and a brand-new one shows where "today" falls. */
async function renderSeriesButton(): Promise<void> {
  const btn = qs<HTMLButtonElement>(container, '#series-link-btn');
  const label = qs(container, '#series-link-label');
  if (!linkedSeriesId) {
    btn.classList.remove('active');
    label.textContent = 'קישור למעקב (קינון / נדידה...)';
    linkedSeriesCache = null;
    return;
  }
  const series = linkedSeriesCache?.id === linkedSeriesId ? linkedSeriesCache : ((await getSeries(linkedSeriesId)) ?? null);
  linkedSeriesCache = series;
  btn.classList.add('active');
  if (!series) { label.textContent = 'מעקב (נמחק)'; return; }
  const iso = fromLocalInputValue(input(container, '#f-datetime').value);
  const asOf = iso ? new Date(iso) : new Date();
  label.textContent = `${series.name} · ${seriesDayLabel(series, asOf)}`;
}

/** Lists active series (matching this form's own species entries surfaced
 * first) to link this observation to, with actions to create a brand-new
 * series or unlink the currently-linked one. */
async function openSeriesPicker(): Promise<void> {
  const active = (await listSeriesRows()).filter((s) => s.status === 'active');
  const currentSpecies = new Set(collectDraftEntries().map((e) => e.species));
  const iso = fromLocalInputValue(input(container, '#f-datetime').value);
  const asOf = iso ? new Date(iso) : new Date();
  const sorted = [...active].sort((a, b) => {
    const am = a.species && currentSpecies.has(a.species) ? 0 : 1;
    const bm = b.species && currentSpecies.has(b.species) ? 0 : 1;
    return am - bm;
  });

  const wrap = document.createElement('div');
  wrap.className = 'series-modal';
  const rowHtml = (s: SeriesRow): string => `
    <button type="button" class="series-pick-row ${linkedSeriesId === s.id ? 'active' : ''}" data-series-id="${s.id}">
      <span class="series-pick-main">
        <span class="series-pick-name">${escapeHtml(s.name)}</span>
        ${s.species ? `<span class="series-pick-species">${escapeHtml(s.species)}</span>` : ''}
      </span>
      <span class="series-pick-day">${escapeHtml(seriesDayLabel(s, asOf))}</span>
    </button>`;
  wrap.innerHTML = `
    <h3>קישור למעקב</h3>
    ${sorted.length ? `<div class="series-pick-list">${sorted.map(rowHtml).join('')}</div>` : '<p class="hint">אין מעקבים פעילים כרגע.</p>'}
    <div class="modal-actions">
      <button type="button" class="btn btn-sm btn-primary" id="series-create-new">${icon('plus')} מעקב חדש</button>
      ${linkedSeriesId ? `<button type="button" class="btn btn-sm" id="series-unlink">ביטול קישור</button>` : ''}
      <button type="button" class="btn btn-sm" id="series-modal-close">סגירה</button>
    </div>`;
  const close = showModal(wrap);

  wrap.querySelectorAll<HTMLElement>('.series-pick-row').forEach((row) => {
    row.addEventListener('click', () => {
      linkedSeriesId = row.dataset.seriesId!;
      close();
      void renderSeriesButton();
      scheduleDraftSave();
    });
  });
  wrap.querySelector('#series-create-new')?.addEventListener('click', () => {
    close();
    void openNewSeriesForLinking();
  });
  wrap.querySelector('#series-unlink')?.addEventListener('click', () => {
    linkedSeriesId = null;
    close();
    void renderSeriesButton();
    scheduleDraftSave();
  });
  wrap.querySelector('#series-modal-close')?.addEventListener('click', () => close());
}

/** Creates a brand-new series and links this observation to it in one step
 * — name/species/start-date/expected-duration all pre-filled from this
 * form's own state (species from the form's single entry if there's exactly
 * one, start date from the form's own date, expected duration remembered
 * from the last series logged for the same species per the user's request).
 * Uses the shared modal (lib/series.ts) so its fields/behavior stay
 * identical to every other place a series gets created. */
async function openNewSeriesForLinking(): Promise<void> {
  const entries = collectDraftEntries();
  const defaultSpecies = entries.length === 1 ? entries[0]!.species : '';
  const iso = fromLocalInputValue(input(container, '#f-datetime').value) || new Date().toISOString();
  const lastForSpecies = defaultSpecies ? await lastSeriesForSpecies(defaultSpecies) : undefined;
  const created = await openCreateSeriesModal(speciesCache, {
    species: defaultSpecies || undefined,
    startDate: iso.slice(0, 10),
    expectedDurationDays: lastForSpecies?.expectedDurationDays,
  });
  if (!created) return;
  linkedSeriesId = created.id;
  await renderSeriesButton();
  scheduleDraftSave();
}

/** Deterministic color for entities that have no stored color of their own
 * (observers) — hashes the name so the same person always gets the same
 * chip color across renders, without needing a persisted field. */
function colorForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return DEFAULT_TAG_COLORS[hash % DEFAULT_TAG_COLORS.length]!;
}

function selectChipHtml(name: string, color: string, iconHtml = ''): string {
  return `<span class="select-chip" style="background:${color}22;color:${color};border-color:${color}66">${iconHtml}${escapeHtml(name)}</span>`;
}

/* ---------- tags (compact dropdown checklist; replaces the old single project field) ---------- */

function renderTagPicker(): void {
  const el = qs(container, '#tag-checks');
  el.innerHTML = availableTags.length
    ? availableTags.map((t) => `
      <label class="filter-modal-check">
        <input type="checkbox" class="f-tag-check" value="${escapeHtml(t.name)}" ${selectedTags.has(t.name) ? 'checked' : ''}>
        <span>${escapeHtml(t.name)}</span>
      </label>`).join('')
    : '<p class="hint" style="padding:2px 0">אין עדיין תגיות — אפשר להוסיף אחת למטה.</p>';
  updateTagsSelectLabel();
}

function updateTagsSelectLabel(): void {
  const el = qs(container, '#tags-select-label');
  el.innerHTML = selectedTags.size
    ? [...selectedTags].map((name) => {
      const t = availableTags.find((x) => x.name === name);
      return selectChipHtml(name, t?.color || colorForName(name));
    }).join('')
    : '<span class="select-placeholder">תגיות</span>';
}

function onTagCheckChange(e: Event): void {
  const cb = (e.target as HTMLElement).closest<HTMLInputElement>('.f-tag-check');
  if (!cb) return;
  if (cb.checked) selectedTags.add(cb.value); else selectedTags.delete(cb.value);
  updateTagsSelectLabel();
}

/* ---------- observers (compact dropdown checklist, same pattern as tags) ---------- */

function renderObserverPicker(): void {
  const el = qs(container, '#observer-checks');
  el.innerHTML = availableObservers.length
    ? availableObservers.map((o) => `
      <label class="filter-modal-check">
        <input type="checkbox" class="f-observer-check" value="${escapeHtml(o.name)}" ${selectedObservers.has(o.name) ? 'checked' : ''}>
        <span>${escapeHtml(o.name)}</span>
      </label>`).join('')
    : '<p class="hint" style="padding:2px 0">אין עדיין צופים שמורים — אפשר להוסיף אחד למטה.</p>';
  updateObserversSelectLabel();
}

function updateObserversSelectLabel(): void {
  const el = qs(container, '#observers-select-label');
  el.innerHTML = selectedObservers.size
    ? [...selectedObservers].map((name) => selectChipHtml(name, colorForName(name))).join('')
    : '<span class="select-placeholder">צופים</span>';
}

function onObserverCheckChange(e: Event): void {
  const cb = (e.target as HTMLElement).closest<HTMLInputElement>('.f-observer-check');
  if (!cb) return;
  if (cb.checked) selectedObservers.add(cb.value); else selectedObservers.delete(cb.value);
  updateObserversSelectLabel();
}

async function onQuickAddObserver(): Promise<void> {
  const inp = input(container, '#f-observer-new');
  const name = inp.value.trim();
  if (!name) return;
  if (!availableObservers.some((o) => o.name === name)) {
    await addObserver(name);
    availableObservers = await listObserverRows();
  }
  selectedObservers.add(name);
  inp.value = '';
  renderObserverPicker();
  scheduleDraftSave();
}

async function onQuickAddTag(): Promise<void> {
  const inp = input(container, '#f-tag-new');
  const name = inp.value.trim();
  if (!name) return;
  if (!availableTags.some((t) => t.name === name)) {
    await addTag(name, DEFAULT_TAG_COLORS[availableTags.length % DEFAULT_TAG_COLORS.length]!, 'tagGeneric');
    availableTags = await listTagRows();
  }
  selectedTags.add(name);
  inp.value = '';
  renderTagPicker();
  scheduleDraftSave();
}

/* ---------- location ---------- */

/** The location name is just a label — a saved location (e.g. "נחל יששכר")
 * can cover a large area, so the observation's own point (GPS fix or map
 * pick) is what records where the bird actually was, and is never replaced
 * by the saved location's point. That point is only a stand-in when there's
 * no real one yet (coordsLocked), and a later GPS fix or map pick replaces it. */
function applyLocationName(name: string): void {
  const saved = savedLocations.get(name.trim());
  const hasRealPoint = currentLat != null && currentLng != null && !coordsLocked;
  if (saved && saved.lat != null && saved.lng != null) {
    if (!hasRealPoint) {
      currentLat = saved.lat;
      currentLng = saved.lng;
      coordsLocked = true;
    }
  } else if (coordsLocked) {
    // The stand-in point belonged to the previously typed saved location.
    currentLat = null;
    currentLng = null;
    coordsLocked = false;
  }
  updateLocationPinUI();
  scheduleDraftSave();
}

/** The ▾ next to the location field: a full picker in a modal (recent first,
 * with search), which a phone's keyboard or scrolling can't close on the user
 * the way the inline dropdown can. Typing a name that isn't listed offers it
 * as a new location. */
async function openLocationSheet(): Promise<void> {
  const field = input(container, '#f-location');
  field.blur();
  if (!locationSuggestions.length) await refreshSuggestionLists();
  const current = field.value.trim();
  const wrap = document.createElement('div');
  wrap.className = 'gallery-assoc-modal';
  wrap.innerHTML = `
    <h3>${icon('pin')} בחירת מיקום</h3>
    <input type="search" class="gallery-assoc-search" placeholder="חיפוש מיקום..." aria-label="חיפוש מיקום">
    <div class="gallery-assoc-list"></div>`;
  const close = showModal(wrap);
  const search = wrap.querySelector<HTMLInputElement>('.gallery-assoc-search')!;
  const listEl = wrap.querySelector<HTMLElement>('.gallery-assoc-list')!;
  const draw = (): void => {
    const q = search.value.trim();
    const items = q ? locationSuggestions.filter((n) => String(n).includes(q)) : locationSuggestions;
    const rows = items.map((n) => `
      <button type="button" class="map-sheet-item" data-name="${escapeHtml(n)}">
        <span class="map-sheet-item-species">${escapeHtml(n)}</span>
        ${n === current ? `<span class="map-sheet-item-date">${icon('check')} נבחר</span>` : ''}
      </button>`);
    if (q && !locationSuggestions.includes(q)) {
      rows.push(`
      <button type="button" class="map-sheet-item" data-name="${escapeHtml(q)}">
        <span class="map-sheet-item-species">${icon('plus')} מיקום חדש: ${escapeHtml(q)}</span>
      </button>`);
    }
    listEl.innerHTML = rows.join('') || '<p class="hint">אין עדיין מיקומים שמורים — הקלידו שם בשדה החיפוש.</p>';
  };
  draw();
  search.addEventListener('input', draw);
  listEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-name]');
    if (!btn) return;
    const name = btn.dataset.name!;
    close();
    field.value = name;
    applyLocationName(name);
  });
}

function updateLocationPinUI(): void {
  const btn = qs<HTMLButtonElement>(container, '#pick-map-btn');
  btn.classList.toggle('locked', coordsLocked);
  const title = coordsLocked
    ? 'נקודת המיקום השמור — לחיצה לסימון הנקודה המדויקת על המפה'
    : currentLat != null && currentLng != null
      ? 'מיקום נבחר — לחיצה לשינוי על המפה'
      : 'בחירת מיקום על המפה';
  btn.title = title;
  btn.setAttribute('aria-label', title);
}

/** A saved location (Settings → ניהול רשימת המיקומים) counts as "here" once
 * a fix lands within this many meters of it. */
const NEARBY_LOCATION_RADIUS_M = 500;

/** Whenever a real point is established — GPS auto-fill or a manual map
 * pick — fills in the name of the closest saved location if one falls within
 * NEARBY_LOCATION_RADIUS_M. Only the name: the point itself is kept (see
 * applyLocationName). Silently no-ops otherwise. */
function maybeSnapToNearbySavedLocation(lat: number, lng: number): void {
  let nearest: LocationRow | null = null;
  let nearestDist = Infinity;
  for (const loc of savedLocations.values()) {
    if (loc.lat == null || loc.lng == null) continue;
    const d = haversineMeters({ lat, lng, t: 0 }, { lat: loc.lat, lng: loc.lng, t: 0 });
    if (d < nearestDist) { nearestDist = d; nearest = loc; }
  }
  const field = input(container, '#f-location');
  if (field.value.trim()) return; // never overwrite a name that's already there (typed, or restored from a draft)
  if (nearest && nearestDist <= NEARBY_LOCATION_RADIUS_M) {
    field.value = nearest.name;
    applyLocationName(nearest.name);
  }
}

function autoFillGps(): void {
  const status = qs(container, '#gps-status');
  if (!navigator.geolocation) { status.textContent = '(GPS לא זמין)'; return; }
  if (currentLat != null && !coordsLocked) return;
  status.textContent = '(מאתר מיקום...)';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      if (currentLat != null && !coordsLocked) { status.textContent = ''; return; } // don't clobber a manual/map choice
      currentLat = pos.coords.latitude;
      currentLng = pos.coords.longitude;
      coordsLocked = false;
      status.textContent = `(דיוק ±${Math.round(pos.coords.accuracy)} מ')`;
      updateLocationPinUI();
      maybeSnapToNearbySavedLocation(currentLat, currentLng);
    },
    () => { status.textContent = ''; },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
  );
}

async function openPicker(): Promise<void> {
  const initial = currentLat != null && currentLng != null ? { lat: currentLat, lng: currentLng } : null;
  const result = await pickLocation(initial);
  if (result) {
    currentLat = result.lat;
    currentLng = result.lng;
    coordsLocked = false;
    qs(container, '#gps-status').textContent = '(נבחר על המפה)';
    updateLocationPinUI();
    maybeSnapToNearbySavedLocation(currentLat, currentLng);
  }
}

/* ---------- species rows (multi-species; per-species qty, note, images) ---------- */

function setEntries(entries: SpeciesEntry[]): void {
  qs(container, '#species-rows').innerHTML = '';
  for (const e of entries) addSpeciesRow(e, false);
}

/** Wires a right-swipe (or long-press) gesture on a species row's card that
 * reveals a delete action at the leading edge — mirrors lib/swipe-actions.ts
 * but single-action (delete only) and also opens on long-press, since a
 * species row doesn't have its own "open detail" tap target to protect. */
function wireSpeciesSwipe(front: HTMLElement, wrap: HTMLElement): void {
  const LONG_PRESS_MS = 500;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let dragging = false;
  let decided: 'h' | 'v' | null = null;
  let longPressTimer: ReturnType<typeof setTimeout> | null = null;

  const openSwipe = (): void => {
    front.style.transition = '';
    front.style.transform = `translateX(${SPECIES_SWIPE_OPEN_PX}px)`;
    if (openSpeciesSwipeWrap && openSpeciesSwipeWrap !== wrap) closeSpeciesSwipe(openSpeciesSwipeWrap);
    wrap.classList.add('sp-swipe-open');
    openSpeciesSwipeWrap = wrap;
    haptic();
  };

  front.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // the quantity dial has its own up/down drag
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea, .qty-dial')) return;
    startX = e.clientX; startY = e.clientY; dx = 0; dragging = true; decided = null;
    front.setPointerCapture(e.pointerId);
    front.style.transition = 'none';
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (dragging && !decided) { dragging = false; openSwipe(); }
    }, LONG_PRESS_MS);
  });
  front.addEventListener('pointermove', (e: PointerEvent) => {
    if (!dragging) return;
    const moveX = e.clientX - startX;
    const moveY = e.clientY - startY;
    if (!decided) {
      if (Math.abs(moveX) < SPECIES_SWIPE_TAP_THRESHOLD && Math.abs(moveY) < SPECIES_SWIPE_TAP_THRESHOLD) return;
      if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
      decided = Math.abs(moveX) > Math.abs(moveY) ? 'h' : 'v';
    }
    if (decided !== 'h' || moveX < 0) return;
    e.preventDefault();
    dx = Math.min(SPECIES_SWIPE_OPEN_PX, moveX);
    front.style.transform = `translateX(${dx}px)`;
  });
  const endDrag = (): void => {
    if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
    if (!dragging) return;
    dragging = false;
    front.style.transition = '';
    if (decided !== 'h') {
      front.style.transform = wrap.classList.contains('sp-swipe-open') ? `translateX(${SPECIES_SWIPE_OPEN_PX}px)` : 'translateX(0)';
      return;
    }
    if (dx < SPECIES_SWIPE_OPEN_PX / 2) { closeSpeciesSwipe(wrap); return; }
    openSwipe();
  };
  front.addEventListener('pointerup', endDrag);
  front.addEventListener('pointercancel', endDrag);
  front.addEventListener('click', (e) => {
    if (decided === 'h') { e.stopPropagation(); e.preventDefault(); return; }
    if (wrap.classList.contains('sp-swipe-open')) { closeSpeciesSwipe(wrap); e.stopPropagation(); e.preventDefault(); }
  });
}

/** Opens a fresh new-observation form pre-filled with one species, copying
 * this observation's date/time/location/tags — with the option to also
 * remove that species from here (persisting the removal immediately if this
 * is an already-saved observation, so it doesn't linger duplicated). */
async function onSplitSpeciesToStandalone(species: string, quantity: number, note: string, removeFromHere: () => void): Promise<void> {
  if (!species) { toast('יש לבחור מין לפני פתיחתו כתצפית נפרדת', true); return; }
  const datePart = input(container, '#f-datetime').value.split('T')[0];
  const locationName = input(container, '#f-location').value.trim();
  const lat = currentLat;
  const lng = currentLng;
  const tags = [...selectedTags];

  const remove = await confirmDialog(`להסיר את "${species}" מהתצפית הנוכחית לאחר פתיחתה כתצפית נפרדת?`, 'הסרה מכאן');
  if (remove) {
    if (editId) {
      const obs = await getObservation(editId);
      if (obs) {
        const remaining = entriesOf(obs).filter((e) => !(e.species === species && e.quantity === quantity && (e.note || '') === note));
        if (remaining.length) await saveObservation({ ...obs, entries: remaining, updatedAt: '' });
      }
    }
    removeFromHere();
  }

  navigate('form', {
    prefillEntries: [note ? { species, quantity, note } : { species, quantity }],
    date: datePart,
    ...(lat != null && lng != null ? { lat, lng } : {}),
    locationName: locationName || undefined,
    prefillTags: tags,
  });
}

/** How rare a species is here (Israel by eBird reports; Tanzania by the pack). */
function rarityOf(name: string): { level: string; label: string } | null {
  if (!name) return null;
  if (activeRegion() === 'tz') return packAbundance(name, 'all');
  return israelAbundance(SPECIES_DETAILS[name]?.sci);
}
const RARE_LEVELS = new Set(['rare', 'vrare', 'vagrant']);

/** The rarity tag under a species row. */
function showRowRarity(row: HTMLElement): void {
  const el = row.querySelector<HTMLElement>('.sp-rarity');
  if (!el) return;
  const name = row.querySelector<HTMLInputElement>('.sp-input')!.value.trim();
  const r = rarityOf(name);
  el.hidden = !r;
  el.innerHTML = r ? `<span class="sp-abund sp-abund-${r.level}">${escapeHtml(r.label)}</span>${RARE_LEVELS.has(r.level) ? '<span class="sp-rarity-note">מין נדיר — כדאי לתעד בתמונה</span>' : ''}` : '';
}

/** A rare species just picked: "are you sure?" — no clears the row. */
async function confirmRareSpecies(row: HTMLElement): Promise<void> {
  const input = row.querySelector<HTMLInputElement>('.sp-input')!;
  const name = input.value.trim();
  showRowRarity(row);
  const r = rarityOf(name);
  if (!r || !RARE_LEVELS.has(r.level) || row.dataset.rareOk === name || row.dataset.rareAsking === name) return;
  row.dataset.rareAsking = name;
  const where = activeRegion() === 'tz' ? 'בטנזניה' : 'בישראל';
  const ok = await confirmDialog(`${name} — ${r.label} ${where}. אתה בטוח שזה המין שראית?`, 'כן, בטוח');
  delete row.dataset.rareAsking;
  if (ok) { row.dataset.rareOk = name; return; }
  input.value = '';
  showRowRarity(row);
  updateSpeciesCountBadge();
  input.focus();
}

function addSpeciesRow(entry: SpeciesEntry, focus: boolean): void {
  const rows = qs(container, '#species-rows');
  const wrap = document.createElement('div');
  wrap.className = 'sp-swipe-wrap';
  const deleteAction = document.createElement('button');
  deleteAction.type = 'button';
  deleteAction.className = 'sp-swipe-delete';
  deleteAction.innerHTML = `${icon('trash')}<span>מחיקה</span>`;
  const row = document.createElement('div');
  row.className = 'sp-entry sp-swipe-front';
  const hasNote = !!entry.note?.trim();
  row.innerHTML = `
    <div class="sp-entry-main">
      <div class="combo sp-combo">
        <input type="text" class="sp-input" aria-label="מין הציפור" value="${escapeHtml(entry.species)}">
        <div class="combo-list" hidden></div>
      </div>
      <div class="qty-dial" title="החזיקו וגררו למעלה או למטה · הקשה להקלדה">
        <span class="qd-side qd-next" aria-hidden="true"></span>
        <input type="number" class="sp-qty" min="0" step="1" inputmode="numeric" value="${entry.quantity}" aria-label="מספר פרטים" readonly>
        <span class="qty-present-label" hidden>נוכח</span>
        <span class="qd-side qd-prev" aria-hidden="true"></span>
      </div>
      <div class="bulk-select sp-edit-select">
        <button type="button" class="btn btn-icon sp-edit-btn${hasNote ? ' has-content' : ''}" title="עריכת מין" aria-label="עריכת מין" aria-expanded="false">${icon('edit')}</button>
        <div class="bulk-select-menu sp-edit-menu" hidden>
          <button type="button" class="sp-menu-item sp-add-img">${icon('camera')} הוספת תמונה</button>
          <button type="button" class="sp-menu-item sp-pick-gallery">${icon('grid')} בחירה מהגלריה</button>
          <button type="button" class="sp-menu-item sp-note-toggle">${icon('document')} הערה למין זה</button>
          <button type="button" class="sp-menu-item sp-split">${icon('openOut')} פתיחה כתצפית עצמאית</button>
          <button type="button" class="sp-menu-item sp-remove danger">${icon('trash')} הסרת מין</button>
        </div>
      </div>
      <input type="file" class="sp-file" accept="image/*,.heic,.tif,.tiff" multiple hidden>
    </div>
    <div class="sp-rarity" hidden></div>
    <div class="sp-entry-second"${hasNote ? '' : ' hidden'}>
      <input type="text" class="sp-note" aria-label="הערה למין זה" value="${escapeHtml(entry.note || '')}">
    </div>
    <div class="sp-thumbs"></div>
  `;
  wrap.append(deleteAction, row);
  rows.appendChild(wrap);
  rowImages.set(row, { pending: [], kept: entry.images ? [...entry.images] : [] });
  // an already-recorded species: its tag, no question
  if (entry.species) { row.dataset.rareOk = entry.species; showRowRarity(row); }
  // A row created with a species already filled in (editing, draft-restore,
  // voice dictation) isn't a fresh live report — never let it drop a pin.
  if (entry.species.trim()) pinnedSpeciesRows.add(row);

  const qtyInput = row.querySelector<HTMLInputElement>('.sp-qty')!;
  const spInput = row.querySelector<HTMLInputElement>('.sp-input')!;
  syncQtyDisplay(row);
  const maybeDropNewSpeciesPin = (): void => {
    if (pinnedSpeciesRows.has(row)) return;
    if (!spInput.value.trim()) return;
    pinnedSpeciesRows.add(row);
    dropReportPin(spInput.value, 'new');
  };
  // A species can only live in one row — if typing/picking one here now
  // matches another row's species, fold this row's count (and note/images,
  // if any) into that row and remove this one instead of leaving a duplicate
  // sitting next to it.
  const maybeMergeDuplicateSpecies = (): boolean => {
    const species = spInput.value.trim();
    if (!species) return false;
    const other = Array.from(container.querySelectorAll<HTMLElement>('#species-rows .sp-entry'))
      .find((r) => r !== row && r.querySelector<HTMLInputElement>('.sp-input')!.value.trim() === species);
    if (!other) return false;
    const otherQtyInput = other.querySelector<HTMLInputElement>('.sp-qty')!;
    const addQty = Math.max(1, parseInt(qtyInput.value, 10) || 1);
    otherQtyInput.value = String(Math.max(1, parseInt(otherQtyInput.value, 10) || 1) + addQty);
    syncQtyDisplay(other);
    const noteText = noteInput.value.trim();
    if (noteText) {
      const otherNoteInput = other.querySelector<HTMLInputElement>('.sp-note')!;
      otherNoteInput.value = otherNoteInput.value.trim() ? `${otherNoteInput.value.trim()}; ${noteText}` : noteText;
      other.querySelector<HTMLElement>('.sp-entry-second')!.hidden = false;
      other.querySelector<HTMLButtonElement>('.sp-edit-btn')!.classList.add('has-content');
    }
    const thisImages = rowImages.get(row);
    const otherImages = rowImages.get(other);
    if (thisImages && otherImages && (thisImages.kept.length || thisImages.pending.length)) {
      otherImages.kept.push(...thisImages.kept);
      otherImages.pending.push(...thisImages.pending);
      void renderRowThumbs(other);
    }
    toast(`המין "${species}" כבר קיים בשורה אחרת — הכמויות אוחדו`, false, 4000);
    doRemove();
    return true;
  };
  let lastQty = Math.max(0, parseInt(qtyInput.value, 10) || 0);
  wireQtyDial(row.querySelector<HTMLElement>('.qty-dial')!, qtyInput, () => syncQtyDisplay(row));
  // A higher number — from the dial or typed — is "another bird here": it
  // drops a live pin on the route map, one per bird added.
  qtyInput.addEventListener('change', () => {
    const newQty = Math.max(0, parseInt(qtyInput.value, 10) || 0);
    if (newQty > lastQty) dropReportPin(spInput.value, 'add', newQty - lastQty);
    lastQty = newQty;
    syncQtyDisplay(row);
  });
  spInput.addEventListener('change', () => {
    // A typo, or a partial name the user never actually finished picking
    // from the suggestion list (e.g. "אייט" instead of the real species
    // "עיט זרעים") — reject it immediately here rather than only at save
    // time, so it's never left sitting in the row looking accepted.
    const typed = spInput.value.trim();
    // an English / scientific name (or another case) of a known species → its name in the list
    const resolved = resolveSpeciesName(typed, speciesCache);
    if (resolved && resolved !== typed) spInput.value = resolved;
    if (typed && !resolved) {
      spInput.value = '';
      toast(`"${typed}" אינו ברשימת המינים — בחרו מין מהרשימה (ניתן להוסיף בטאב "מינים")`, true, 5000);
      updateSpeciesCountBadge();
      return;
    }
    if (!maybeMergeDuplicateSpecies()) maybeDropNewSpeciesPin();
    updateSpeciesCountBadge();
    void confirmRareSpecies(row);
  });

  const editBtn = row.querySelector<HTMLButtonElement>('.sp-edit-btn')!;
  const editMenu = row.querySelector<HTMLElement>('.sp-edit-menu')!;
  // A row in the middle of a long list otherwise has its open menu painted
  // *underneath* every row below it — `.sp-swipe-front` (this row) sets its
  // own `position:relative; z-index:1` for the swipe-to-delete reveal, which
  // makes it a self-contained stacking context, so the menu's own z-index
  // can never outrank a later sibling row no matter how high it's set. Lift
  // this row's whole context above its siblings for as long as its menu is
  // open (see `.sp-menu-open` in app.css) — every path that can close the
  // menu goes through closeEditMenu() so the class always comes back off.
  const closeEditMenu = (): void => {
    editMenu.hidden = true;
    editBtn.setAttribute('aria-expanded', 'false');
    row.classList.remove('sp-menu-open');
  };
  const disposeEditMenu = wireDropdown(editBtn, editMenu, (open) => {
    row.classList.toggle('sp-menu-open', open);
  });

  const noteToggleBtn = row.querySelector<HTMLButtonElement>('.sp-note-toggle')!;
  const secondRow = row.querySelector<HTMLElement>('.sp-entry-second')!;
  const noteInput = row.querySelector<HTMLInputElement>('.sp-note')!;
  noteToggleBtn.addEventListener('click', () => {
    closeEditMenu();
    secondRow.hidden = !secondRow.hidden;
    if (!secondRow.hidden) noteInput.focus();
  });
  noteInput.addEventListener('input', () => {
    editBtn.classList.toggle('has-content', !!noteInput.value.trim());
  });

  wireCombo(
    spInput,
    row.querySelector<HTMLElement>('.sp-combo .combo-list')!,
    () => speciesSuggestOrder,
    {
      ...speciesComboOptions(),
      getDefault: () => (seenSpeciesCache.length || activeRegion() !== 'tz' ? seenSpeciesCache : speciesSuggestOrder),
      onSelect: () => { if (!maybeMergeDuplicateSpecies()) maybeDropNewSpeciesPin(); updateSpeciesCountBadge(); void confirmRareSpecies(row); },
      // the rarity right in the suggestions, before picking
      badge: (s) => { const r = rarityOf(s); return r ? `<span class="sp-abund sp-abund-${r.level}">${escapeHtml(r.label)}</span>` : ''; },
    },
  );

  const fileInput = row.querySelector<HTMLInputElement>('.sp-file')!;
  row.querySelector('.sp-add-img')!.addEventListener('click', () => {
    closeEditMenu();
    fileInput.click();
  });
  fileInput.addEventListener('change', (e) => {
    const files = (e.target as HTMLInputElement).files;
    const st = rowImages.get(row)!;
    if (files) for (const file of Array.from(files)) {
      st.pending.push({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file) });
    }
    fileInput.value = '';
    void renderRowThumbs(row);
  });

  row.querySelector('.sp-pick-gallery')!.addEventListener('click', () => {
    closeEditMenu();
    void pickFromGallery(obsId).then((picked) => {
      if (!picked.length) return;
      rowImages.get(row)!.kept.push(...picked);
      void renderRowThumbs(row);
      scheduleDraftSave();
    });
  });

  const doRemove = (): void => {
    closeEditMenu();
    if (container.querySelectorAll('#species-rows .sp-entry').length > 1) {
      disposeEditMenu();
      wrap.remove();
    } else {
      spInput.value = '';
      noteInput.value = '';
      secondRow.hidden = true;
      editBtn.classList.remove('has-content');
      qtyInput.value = '0';
      syncQtyDisplay(row);
      rowImages.set(row, { pending: [], kept: [] });
      pinnedSpeciesRows.delete(row);
      closeSpeciesSwipe(wrap);
      void renderRowThumbs(row);
    }
    updateSpeciesCountBadge();
    scheduleDraftSave();
  };
  row.querySelector('.sp-remove')!.addEventListener('click', doRemove);
  deleteAction.addEventListener('click', () => { haptic(); doRemove(); });
  wireSpeciesSwipe(row, wrap);

  row.querySelector('.sp-split')!.addEventListener('click', () => {
    closeEditMenu();
    void onSplitSpeciesToStandalone(spInput.value.trim(), Math.max(1, parseInt(qtyInput.value, 10) || 1), noteInput.value.trim(), doRemove);
  });

  void renderRowThumbs(row);
  if (focus) row.querySelector<HTMLInputElement>('.sp-input')!.focus();
  updateSpeciesCountBadge();
}

async function renderRowThumbs(row: HTMLElement): Promise<void> {
  const wrap = row.querySelector<HTMLElement>('.sp-thumbs')!;
  const st = rowImages.get(row)!;
  wrap.innerHTML = '';
  for (const img of st.kept) {
    const div = document.createElement('div');
    div.className = 'img-thumb';
    const el = document.createElement('img');
    el.alt = img.name || 'תמונה';
    div.appendChild(el);
    void getImageObjectUrl(img, obsId).then((url) => { if (url) el.src = url; });
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'rm';
    rm.textContent = '✕';
    rm.onclick = (): void => { st.kept = st.kept.filter((i) => i !== img); void renderRowThumbs(row); };
    div.appendChild(rm);
    wrap.appendChild(div);
  }
  for (const p of st.pending) {
    const div = document.createElement('div');
    div.className = 'img-thumb';
    div.innerHTML = `<img src="${p.url}" alt="">`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'rm';
    rm.textContent = '✕';
    rm.onclick = (): void => {
      URL.revokeObjectURL(p.url);
      st.pending = st.pending.filter((x) => x !== p);
      void renderRowThumbs(row);
    };
    div.appendChild(rm);
    wrap.appendChild(div);
  }
}

/* ---------- save ---------- */

/** Races a promise against a timeout so a stuck IndexedDB transaction (e.g.
 * contending with a Firebase sync write) surfaces as a clear, retryable
 * error after a long GPS session instead of leaving the save button looking
 * permanently unresponsive with no feedback at all — the underlying
 * operation isn't actually cancelled, but `saveObservation`/`saveTrack` are
 * plain upserts keyed by this form's stable `obsId`, so a retry (or the
 * original call quietly finishing late) is always safe to land twice. */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
  ]);
}

async function onSave(e: Event): Promise<void> {
  e.preventDefault();
  const rowEls = Array.from(container.querySelectorAll<HTMLElement>('#species-rows .sp-entry'));
  const iso = fromLocalInputValue(input(container, '#f-datetime').value);
  if (!iso) { toast('תאריך לא תקין', true); return; }
  if (!input(container, '#f-location').value.trim()) { toast('יש להזין מיקום תצפית', true); return; }
  const mediaLink = input(container, '#f-media-link').value.trim();
  if (mediaLink && !safeHttpUrl(mediaLink)) {
    toast('קישור התמונות/סרטונים אינו תקין — יש להזין כתובת מלאה שמתחילה ב-https://', true, 5000);
    return;
  }

  const saveBtn = qs<HTMLButtonElement>(container, '#save-btn');
  if (saveBtn.disabled) return; // already saving — ignore a double-tap instead of racing two saves
  const originalLabel = saveBtn.innerHTML;
  saveBtn.disabled = true;
  saveBtn.innerHTML = `${icon('save')} שומר...`;

  // Everything from here on used to run with no failure handling at all: an
  // exception (a full IndexedDB, a stuck transaction, anything) became an
  // unhandled promise rejection that the submit handler swallowed silently —
  // the button just looked dead, with zero indication anything went wrong.
  // The draft (species/track already autosaved every couple of seconds) is
  // deliberately left untouched on failure, so it's still resumable from the
  // Home screen's draft banner even if this save attempt didn't make it.
  try {
    const entries: SpeciesEntry[] = [];
    const keptIds = new Set<string>();
    for (const row of rowEls) {
      const species = row.querySelector<HTMLInputElement>('.sp-input')!.value.trim();
      if (!species) continue;
      if (!speciesCache.includes(species)) {
        toast(`"${species}" אינו ברשימת המינים — בחרו מין מהרשימה (ניתן להוסיף בטאב "מינים")`, true, 5000);
        return;
      }
      const quantity = Math.max(1, parseInt(row.querySelector<HTMLInputElement>('.sp-qty')!.value, 10) || 1);
      const note = row.querySelector<HTMLInputElement>('.sp-note')!.value.trim();
      const st = rowImages.get(row)!;
      const images: ObservationImage[] = [...st.kept];
      for (const p of st.pending) {
        const { date, source } = await resolvePhotoDate(p.file);
        await saveMedia({
          id: p.id, obsId, name: p.file.name || 'image', mime: p.file.type, blob: p.file,
          takenAt: date.toISOString(), takenAtSource: source,
        });
        images.push({ localId: p.id, name: p.file.name || 'image' });
      }
      images.forEach((i) => i.localId && keptIds.add(i.localId));
      const entry: SpeciesEntry = { species, quantity };
      if (note) entry.note = note;
      if (images.length) entry.images = images;
      entries.push(entry);
    }
    if (!entries.length) { toast('יש לבחור לפחות מין ציפור אחד', true); return; }

    // on edit: delete media blobs that were removed
    if (editId) {
      const existing = await mediaForObservation(obsId);
      for (const m of existing) {
        if (!keptIds.has(m.id)) await deleteMedia(m.id);
      }
    }

    const prev = editId ? await getObservation(editId) : null;
    const obs: Observation = {
      ...(prev ?? {}),
      id: obsId,
      dateTime: iso,
      locationName: input(container, '#f-location').value.trim(),
      lat: currentLat,
      lng: currentLng,
      // `project` is deprecated but kept in sync (first tag) for any code path
      // not yet migrated off it — see types.ts.
      tags: [...selectedTags],
      project: [...selectedTags][0] || '',
      entries,
      images: [], // per-species now; keep empty for legacy field
      notes: qs<HTMLTextAreaElement>(container, '#f-notes').value,
      mediaLink,
      observers: [...selectedObservers],
      seriesId: linkedSeriesId || undefined,
      // a new observation logged while the Tanzania list is active (matters only without a point)
      ...(!prev && activeRegion() === 'tz' ? { region: 'tz' as const } : {}),
      deleted: false,
      updatedAt: '',
    };
    // Stopped here, before either await below, rather than after both — the
    // periodic autosave (or a still-pending debounced one) firing anywhere
    // during this save would resave the draft, and since that can land
    // *after* clearDraft() runs below, the draft would silently resurrect
    // itself right after being saved.
    stopDraftAutosave();
    await withTimeout(saveObservation(obs), 20000, 'שמירת התצפית ארכה זמן רב מדי');
    const trackResult = await withTimeout(stopAndSaveTrack(obsId), 20000, 'שמירת מסלול ה-GPS ארכה זמן רב מדי');
    clearDraft(editId || obsId);
    const savedMsg = editId ? 'התצפית עודכנה ✓' : 'התצפית נשמרה ✓';
    if (trackResult === 'insufficient-points') {
      toast(`${savedMsg} — אך מסלול ה-GPS לא נשמר: נאספו פחות מ-2 נקודות מיקום (ההקלטה הייתה קצרה מדי, או שהמכשיר לא הספיק לקבל מיקום)`, true, 8000);
    } else {
      toast(savedMsg);
    }
    justSaved = true;
    navigate('cards');
  } catch (err) {
    console.error('Observation save failed:', err);
    toast('שמירת התצפית נכשלה — נסו שוב. הטיוטה שלכם (כולל מסלול ה-GPS) נשמרה אוטומטית ותוכלו לשחזר אותה ממסך הבית אם תצטרכו לרענן את האפליקציה.', true, 9000);
  } finally {
    saveBtn.disabled = false;
    saveBtn.innerHTML = originalLabel;
  }
}
