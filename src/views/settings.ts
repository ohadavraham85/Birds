/* views/settings.ts — הגדרות: מסך קטגוריות (עיצוב / סנכרון וגיבוי / רשימות /
 * ייבוא תמונות / התראות / נתונים מקומיים), כל קטגוריה נפתחת כמסך משלה. */

import { listAllKnownSpecies, listRegionSpeciesRows, isTanzaniaEnabled, setTanzaniaEnabled, activeRegion, setActiveRegion, isRegionAutoSwitch, setRegionAutoSwitch, TZ_SPECIES_COUNT, TZ_NORTHERN_COUNT, TZ_SHARED_COUNT, type Region } from '../lib/regions';
import {
  addSpecies, deleteSpecies,
  listLocationRows, addLocation, updateLocationCoords, deleteLocation, seedLocationsFromObservations,
  listTagRows, addTag, updateTag, deleteTag,
  listObserverRows, addObserver, deleteObserver,
  findDuplicateSpeciesGroups, findDuplicateLocationGroups,
  mergeSpeciesNames, mergeLocationNames,
  clearAllData, listObservations, getObservation, saveObservation,
  putObservationRaw, saveMedia, repairMissingImageLinks,
  putTrackRaw, putSeriesRaw, putEquipmentRaw, putWaypointRaw,
  listFiles, saveFile, getFile, deleteFile,
} from '../db/repository';
import { equipmentHtml, wireEquipment } from './equipment';
import { openSpeciesDetailsEditor } from '../lib/species-details-editor';
import { buildFullBackup, openDriveBackup, lastDriveBackup } from '../lib/backup';
import type { DuplicateGroup } from '../db/repository';
import { getFirebaseSyncCode, configureFirebaseSync, onFirebaseSyncStatus, isFirebaseSyncActive, forceResyncListsFromCloud, retryMediaUploads, pullAllObservationMedia, retryMissingGalleryDownloads, type FirebaseSyncStatus } from '../firebase/firestore-sync';
import {
  notificationsSupported, permissionState, requestPermission,
  isEnabled, setEnabled, isMigrationEnabled, setMigrationEnabled, isOnThisDayEnabled, setOnThisDayEnabled,
  isInactivityEnabled, setInactivityEnabled,
  checkAndNotify, type NotifPermission,
} from '../lib/notifications';
import { LocalNotifications } from '@capacitor/local-notifications';
import { trackerDiagnostics, openPhoneSettings, ensureTrackerPermission, trackerStatus, startTracker, stopTracker, clearTracker, TRACKING_NOTIFICATION_ID, type TrackerDiagnostics } from '../lib/tracker';
import { fmtDistance } from '../lib/gps-track';
import { nearbyStatus, configureNearby, requestNearbyPermission, syncNearbySites, type NearbyStatus } from '../lib/nearby-sites';
import { WIDGET_KINDS, widgetProviders, pinWidget, refreshWidgets, type WidgetKind } from '../lib/widgets';
import { pickLocation, type LatLng } from '../lib/location-picker';
import { toast, confirmDialog, fmtDateTime, showModal } from '../lib/ui';
import { isPatternLockEnabled, clearPatternLock, renderPatternSetup } from '../lib/pattern-lock';
import { escapeHtml } from '../lib/markdown';
import { parseCsv, mapHeaders, parseCoordinates, parseDateTime, type HeaderMap, type CsvField } from '../lib/csv';
import { qs, input } from '../lib/dom';
import { icon, type IconName } from '../lib/icons';
import { readExifDate } from '../lib/exif';
import { primarySpecies } from '../lib/observation';
import {
  FONT_WEIGHTS, DISPLAY_MODES, currentZoom, setZoom, ZOOM_MIN, ZOOM_MAX, ZOOM_STEP, PALETTES, currentPalette, setPalette, type Palette,
  currentFontWeight, currentDisplayMode,
  setFontWeight, setDisplayMode,
  currentBgPhoto, setBgPhoto, currentCardTransparency, setCardTransparency, MAX_CARD_TRANSPARENCY,
  type FontWeightId, type DisplayModeId,
} from '../lib/theme';
import { assistantHtml, wireAssistant } from './settings-assistant';
import { syncGeminiKey } from '../lib/gemini';
import type { ViewParams } from './view';
import type { Observation, LocationRow, TagRow, TagIconName, ObserverRow, ObservationTrack, SeriesRow, EquipmentItem, Waypoint } from '../types';
import { TAG_ICON_NAMES } from '../types';
import { isNativeApp, shareOrDownload } from '../lib/native';

const TAG_ICON_LABELS: Record<TagIconName, string> = {
  tagRaptor: 'דורסים', tagOwl: 'ינשופים', tagHeron: 'אנפתאים/שיטנים', tagDuck: 'עופות מים',
  tagSongbird: 'ציפורי שיר', tagGull: 'שחפים', tagWoodpecker: 'נקרים', tagDove: 'יונים',
  tagShorebird: 'חופמאים', tagGeneric: 'כללי',
};

let container: HTMLElement;
let unsubStatus: (() => void) | null = null;
let speciesDupeGroups: DuplicateGroup[] = [];
let locationDupeGroups: DuplicateGroup[] = [];
let renamingSpecies: string | null = null;
let renamingLocation: string | null = null;
let renamingTag: string | null = null;
let selectedSpeciesNames = new Set<string>();
let selectedLocationNames = new Set<string>();
let newLocationCoords: LatLng | null = null;
let locationSearchQuery = '';
let speciesSearchQuery = '';
let tagSearchQuery = '';
let observerSearchQuery = '';

interface PhotoImportRow {
  file: File;
  date: Date;
  dateSource: 'exif' | 'file';
  url: string;
  obsId: string | null;
}
let photoImportRows: PhotoImportRow[] = [];
let photoImportObsCache: Observation[] = [];

/* ---------- category menu ---------- */

type SettingsCategory = 'appearance' | 'sync' | 'assistant' | 'lists' | 'packs' | 'equipment' | 'photos' | 'notifications' | 'widgets' | 'files' | 'security' | 'data';
let activeCategory: SettingsCategory | null = null;

const CATEGORY_META: Record<SettingsCategory, { icon: IconName; title: string; subtitle: string }> = {
  appearance: { icon: 'palette', title: 'עיצוב', subtitle: 'ערכת נושא, צבעים, גודל ומשקל טקסט' },
  sync: { icon: 'cloud', title: 'סנכרון וגיבוי', subtitle: 'סנכרון לענן (Firebase), גיבוי ושחזור' },
  assistant: { icon: 'sparkles', title: 'עוזר קולי', subtitle: 'מפתח Gemini לפתיחת תצפית, הוספת ציפורים ושאלות בקול' },
  lists: { icon: 'list', title: 'ניהול רשימות', subtitle: 'מינים, מיקומים, תגיות וצופים' },
  packs: { icon: 'globe', title: 'חבילות מינים', subtitle: 'רשימת מינים לטיול בחו״ל: טנזניה' },
  equipment: { icon: 'binoculars', title: 'מלאי ציוד', subtitle: 'מצלמות, עדשות, משקפות וציוד נלווה — סינון וייצוא' },
  photos: { icon: 'camera', title: 'ייבוא תמונות', subtitle: 'שיוך תמונות לתצפיות לפי תאריך' },
  notifications: { icon: 'bell', title: 'התראות', subtitle: 'תזכורות נדידה, "בתאריך הזה" וחוסר פעילות' },
  widgets: { icon: 'grid', title: 'ווידג\'טים', subtitle: 'הוספת ווידג\'טים למסך הבית של הטלפון' },
  files: { icon: 'folder', title: 'קבצים', subtitle: 'דוחות תצפית וקבצים חיצוניים' },
  security: { icon: 'lock', title: 'נעילת דפוס', subtitle: 'הגנה על האפליקציה בעזרת דפוס נעילה' },
  data: { icon: 'database', title: 'נתונים מקומיים', subtitle: 'מידע על המכשיר, מחיקת הכל' },
};

export function init(el: HTMLElement): void {
  container = el;
}

/** Opens straight on one category (e.g. the voice assistant's "להגדרות"). */
export function setParams(params: ViewParams): void {
  if (params.settingsCategory && params.settingsCategory in CATEGORY_META) activeCategory = params.settingsCategory as SettingsCategory;
}

function renderCategoryMenu(): void {
  container.innerHTML = `
    <h2>הגדרות</h2>
    <div class="settings-menu">
      ${(Object.keys(CATEGORY_META) as SettingsCategory[]).filter((id) => id !== 'widgets' || isNativeApp()).map((id) => {
        const c = CATEGORY_META[id];
        return `
        <button type="button" class="settings-menu-row" data-cat="${id}">
          <span class="settings-menu-icon">${icon(c.icon)}</span>
          <span class="settings-menu-text"><strong>${c.title}</strong><span class="hint">${c.subtitle}</span></span>
        </button>`;
      }).join('')}
    </div>
  `;
  qs(container, '.settings-menu').addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.settings-menu-row');
    if (!btn) return;
    activeCategory = btn.dataset.cat as SettingsCategory;
    void activate();
  });
}

function fbStatusText(s: FirebaseSyncStatus): string {
  if (s.state === 'idle' && s.lastSync) return `הסנכרון לענן הושלם בהצלחה (${fmtDateTime(s.lastSync)})`;
  if (s.state === 'syncing') return 'מסנכרן עם הענן...';
  if (s.state === 'offline') {
    return s.pending
      ? 'יש שינויים מקומיים שטרם עלו לענן — יסתנכרנו אוטומטית כשיחזור החיבור'
      : 'הסנכרון לענן כשל — מצב אופליין / יש לבדוק חיבור לרשת';
  }
  if (s.state === 'error') return 'הסנכרון לענן כשל — יש לבדוק חיבור לרשת' + (s.message ? ` (${s.message})` : '');
  return 'לא מוגדר';
}

export async function activate(): Promise<void> {
  const obsCount = (await listObservations()).length;
  const fbCode = await getFirebaseSyncCode();
  let version = __APP_VERSION__;
  if (!version) { try { version = (await (await fetch('version.json')).json()).version; } catch { /* dev */ } }

  const notifSupported = notificationsSupported();
  const notifPermission = permissionState();
  const notifEnabled = await isEnabled();
  const notifMigration = await isMigrationEnabled();
  const notifOnThisDay = await isOnThisDayEnabled();
  const notifInactivity = await isInactivityEnabled();

  const activeFontWeight = currentFontWeight();

  unsubStatus?.();
  unsubStatus = null;

  if (!activeCategory) { renderCategoryMenu(); return; }

  // Pick up a Gemini key pasted on another device (or share this one).
  if (activeCategory === 'assistant') await syncGeminiKey();

  const meta = CATEGORY_META[activeCategory];
  container.innerHTML = `
    <div class="settings-subhead">
      <button type="button" class="btn btn-sm" id="settings-back">→ הגדרות</button>
      <h2>${icon(meta.icon)} ${meta.title}</h2>
    </div>
    ${activeCategory === 'appearance' ? appearanceHtml(activeFontWeight, currentDisplayMode()) : ''}
    ${activeCategory === 'sync' ? syncHtml(fbCode) : ''}
    ${activeCategory === 'assistant' ? assistantHtml() : ''}
    ${activeCategory === 'notifications' ? notificationsHtml(notifSupported, notifPermission, notifEnabled, notifMigration, notifOnThisDay, notifInactivity) : ''}
    ${activeCategory === 'widgets' ? '<div class="settings-card" id="s-widgets">בודק...</div>' : ''}
    ${activeCategory === 'lists' ? listsHtml() : ''}
    ${activeCategory === 'packs' ? packsHtml() : ''}
    ${activeCategory === 'equipment' ? equipmentHtml() : ''}
    ${activeCategory === 'photos' ? photosHtml() : ''}
    ${activeCategory === 'files' ? filesHtml() : ''}
    ${activeCategory === 'security' ? securityHtml(isPatternLockEnabled()) : ''}
    ${activeCategory === 'data' ? dataHtml(obsCount, version) : ''}
  `;

  qs(container, '#settings-back').addEventListener('click', () => { activeCategory = null; void activate(); });

  if (activeCategory === 'appearance') wireAppearance();
  if (activeCategory === 'sync') wireSync();
  if (activeCategory === 'assistant') wireAssistant(container);
  if (activeCategory === 'notifications' && notifSupported) wireNotifications();
  if (activeCategory === 'widgets') void renderWidgetsCard();
  if (activeCategory === 'lists') wireLists();
  if (activeCategory === 'packs') wirePacks();
  if (activeCategory === 'equipment') wireEquipment(container);
  if (activeCategory === 'photos') wirePhotos();
  if (activeCategory === 'files') wireFiles();
  if (activeCategory === 'security') wireSecurity();
  if (activeCategory === 'data') wireData();
}

/* ---------- עיצוב ---------- */

/** A set's card: a mini screen in its own colors — top bar in its accent
 * gradient, a card with two text lines and an accent dot. */
function paletteSwatchHtml(p: Palette, activeId: string): string {
  return `
    <button type="button" class="palette-swatch${p.id === activeId ? ' active' : ''}" data-palette="${p.id}"
      style="--pv-bg:${p.bg};--pv-card:${p.card};--pv-text:${p.text};--pv-accent:${p.accent};--pv-accent2:${p.accent2}">
      <span class="palette-preview" aria-hidden="true">
        <span class="pv-bar"></span>
        <span class="pv-card"><span class="pv-line"></span><span class="pv-line pv-short"></span><span class="pv-dot"></span></span>
      </span>
      <span class="palette-name">${escapeHtml(p.label)}</span>
    </button>`;
}

function appearanceHtml(activeFontWeight: FontWeightId, activeDisplayMode: DisplayModeId): string {
  const activePalette = currentPalette().id;
  return `
    <div class="settings-card">
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        התאימו את מראה האפליקציה — כל שינוי חל מיד ונשמר במכשיר זה.
      </p>

      <h4>ערכות צבעים</h4>
      <p class="hint" style="margin-top:0">בכל ערכה הרקע, הכרטיסים, הטקסט ושני צבעי הדגש (במעבר צבע) מתאימים זה לזה.</p>
      <h5 class="palette-group-title">בהירות</h5>
      <div class="palette-picker" id="s-palette-picker">
        ${PALETTES.filter((p) => !p.dark).map((p) => paletteSwatchHtml(p, activePalette)).join('')}
      </div>
      <h5 class="palette-group-title">כהות</h5>
      <div class="palette-picker" id="s-palette-picker-dark">
        ${PALETTES.filter((p) => p.dark).map((p) => paletteSwatchHtml(p, activePalette)).join('')}
      </div>

      <h4>גודל התצוגה</h4>
      <div class="zoom-row">
        <span class="zoom-a zoom-a-sm" aria-hidden="true">א</span>
        <input type="range" id="s-zoom" min="${ZOOM_MIN}" max="${ZOOM_MAX}" step="${ZOOM_STEP}" value="${currentZoom()}" aria-label="גודל התצוגה">
        <span class="zoom-a zoom-a-lg" aria-hidden="true">א</span>
        <output id="s-zoom-val" for="s-zoom">${currentZoom()}%</output>
      </div>
      <p class="hint" style="margin:4px 0 14px">מגדיל או מקטין את כל המסך: טקסט, אייקונים, כפתורים והשורות העליונה והתחתונה. <button type="button" class="home-link" id="s-zoom-reset">חזרה ל-100%</button></p>

      <div class="row-2">
        <div>
          <h4>משקל טקסט</h4>
          <div class="seg-toggle" id="s-font-weight-picker">
            ${FONT_WEIGHTS.map((f) => `<button type="button" class="seg-btn${f.id === activeFontWeight ? ' active' : ''}" data-font-weight="${f.id}">${escapeHtml(f.label)}</button>`).join('')}
          </div>
        </div>
      </div>

      <h4>תצוגה (נייד/מחשב)</h4>
      <div class="seg-toggle" id="s-display-mode-picker">
        ${DISPLAY_MODES.map((d) => `<button type="button" class="seg-btn${d.id === activeDisplayMode ? ' active' : ''}" data-display-mode="${d.id}">${escapeHtml(d.label)}</button>`).join('')}
      </div>

      <h4>שקיפות השכבה הקדמית מעל תמונות הרקע</h4>
      <div class="range-row">
        <input type="range" id="s-bg-photo" min="0" max="100" step="5" value="${currentBgPhoto()}" aria-label="שקיפות השכבה הקדמית">
        <span id="s-bg-photo-val" class="range-val">${currentBgPhoto()}%</span>
      </div>
      <p class="range-hint">0% — רקע חלק, בלי תמונה · 100% — התמונה במלואה</p>

      <h4>שקיפות הכרטיסים</h4>
      <div class="range-row">
        <input type="range" id="s-card-transparency" min="0" max="${MAX_CARD_TRANSPARENCY}" step="5" value="${currentCardTransparency()}" aria-label="שקיפות הכרטיסים">
        <span id="s-card-transparency-val" class="range-val">${currentCardTransparency()}%</span>
      </div>
      <p class="range-hint">0% — כרטיסים אטומים · ${MAX_CARD_TRANSPARENCY}% — כמעט שקופים, התמונה נראית דרכם</p>

      <h4>תצוגה מקדימה</h4>
      <div class="appearance-preview">
        <div class="appearance-preview-card">
          <span class="appearance-preview-eyebrow">${icon('bird')} ציפור היום</span>
          <span class="appearance-preview-title">חוגלה</span>
          <span class="appearance-preview-body">דוגמת טקסט משני — כך ייראו תיאורים ופרטים נוספים באפליקציה.</span>
          <button type="button" class="btn btn-primary appearance-preview-btn">${icon('save')} כפתור לדוגמה</button>
        </div>
      </div>
    </div>
  `;
}

function wireAppearance(): void {
  qs(container, '#s-palette-picker').addEventListener('click', onPalettePick);
  qs(container, '#s-palette-picker-dark').addEventListener('click', onPalettePick);
  const zoom = input(container, '#s-zoom');
  const zoomVal = qs(container, '#s-zoom-val');
  // live while dragging, so the change is seen as it's made
  zoom.addEventListener('input', () => { zoomVal.textContent = `${zoom.value}%`; setZoom(Number(zoom.value)); });
  qs(container, '#s-zoom-reset').addEventListener('click', () => { zoom.value = '100'; zoomVal.textContent = '100%'; setZoom(100); });
  qs(container, '#s-font-weight-picker').addEventListener('click', onFontWeightPick);
  qs(container, '#s-display-mode-picker').addEventListener('click', onDisplayModePick);
  const bgRange = qs<HTMLInputElement>(container, '#s-bg-photo');
  bgRange.addEventListener('input', () => {
    setBgPhoto(Number(bgRange.value));
    qs(container, '#s-bg-photo-val').textContent = `${bgRange.value}%`;
  });
  const cardRange = qs<HTMLInputElement>(container, '#s-card-transparency');
  cardRange.addEventListener('input', () => {
    setCardTransparency(Number(cardRange.value));
    qs(container, '#s-card-transparency-val').textContent = `${cardRange.value}%`;
  });
}

/* ---------- סנכרון וגיבוי ---------- */

function syncHtml(fbCode: string): string {
  return `
    <div class="settings-card">
      <h3>${icon('cloud')} סנכרון לענן (Firebase)</h3>
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        סנכרון דו-כיווני בזמן-אמת דרך Firebase. מזינים אותו "קוד משפחה" בכל
        המכשירים (טלפון, מחשב וכו') ותצפיות/מינים/מיקומים/תגיות/תמונות
        שנשמרים באחד מופיעים אוטומטית בשאר. עובד גם ללא רשת — השינויים נשמרים
        מיידית במכשיר ומסתנכרנים אוטומטית כשחוזר החיבור.
      </p>
      <div class="field">
        <label for="s-fb-code">קוד משפחה <span class="hint">(בחרו מחרוזת ייחודית וסודית; אותו הקוד בכל המכשירים)</span></label>
        <input type="text" id="s-fb-code" dir="ltr" style="text-align:left" placeholder="לדוגמה: ohad-birds-2026" value="${escapeHtml(fbCode)}">
      </div>
      <button class="btn btn-primary" id="s-fb-save">${icon('save')} שמירה והפעלה</button>
      <div class="settings-status" id="s-fb-status"></div>
      ${isFirebaseSyncActive() ? `
        <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line)">
          <p style="font-size:.85rem;color:var(--ink-soft);margin-top:0">
            אם מכשיר אחר עשה שינויים (למשל מיזוג כפילויות ברשימת המינים) שלא
            מופיעים כאן, אפשר לאלץ סנכרון מחדש של רשימות המינים/מיקומים/תגיות
            מהענן — זה דורס את המצב המקומי שלהן במכשיר הזה בלי תנאי.
          </p>
          <button class="btn btn-sm" id="s-fb-resync">${icon('refresh')} סנכרון מחדש של הרשימות מהענן</button>
          <p style="font-size:.85rem;color:var(--ink-soft);margin:12px 0 0">
            אם הפעלתם את Firebase Storage אחרי הסנכרון הראשוני (למשל שדרוג
            מהתוכנית החינמית), תמונות ישנות שנשמרו קודם לא יעלו לענן באופן
            אוטומטי — הכפתור הזה מנסה שוב להעלות את כל התמונות והקבצים המקומיים.
          </p>
          <button class="btn btn-sm" id="s-fb-retry-media">${icon('upload')} ניסיון חוזר להעלאת תמונות וקבצים</button>
          <p style="font-size:.85rem;color:var(--ink-soft);margin:12px 0 0">
            הורדת תמונה למכשיר קורית באופן אוטומטי רק כשפותחים ממש את התצפית
            שהיא שייכת אליה — אם תמונות שהועלו במכשיר אחר לא מופיעות כאן
            בגלריה, הכפתור הזה מוריד מהענן למכשיר הזה את כל התמונות שעדיין
            חסרות לו.
          </p>
          <button class="btn btn-sm" id="s-fb-pull-media">${icon('download')} הורדת כל התמונות מהענן</button>
          <p style="font-size:.85rem;color:var(--ink-soft);margin:12px 0 0">
            תמונה שתויגה למין ישירות מהגלריה (לא דרך תצפית) מורדת למכשיר
            באופן אוטומטי — אבל תקלת רשת חד-פעמית יכולה להשאיר תמונה כזו בלי
            שהמכשיר הזה בכלל שמר אותה, כך שהיא לא מופיעה בשום מקום (לא במין,
            לא בגלריה). הכפתור הזה מנסה שוב להוריד את כל מה שחסר.
          </p>
          <button class="btn btn-sm" id="s-fb-pull-gallery">${icon('download')} ניסיון חוזר להורדת תמונות גלריה חסרות</button>
          <p style="font-size:.85rem;color:var(--ink-soft);margin:12px 0 0">
            תמונות ששויכו למין דרך תצפית לפני עדכון מסוים ("שיוך תמונה למין
            ואז לתצפית") לא נשאו איתן את קישור ההורדה מהענן, אז מכשיר שאין לו
            את התמונה מקומית לא יכול להציג אותן בכלל — התמונה "נראית כאילו
            קיימת" (המין יודע עליה) אך לא נטענת בפועל. הכפתור הזה מתקן את
            הקישור החסר בלי צורך בהעלאה מחדש, בהתבסס על מה שכבר יש במכשיר.
          </p>
          <button class="btn btn-sm" id="s-fb-repair-links">${icon('link')} תיקון קישורי תמונות שבורות</button>
        </div>` : ''}
    </div>

    <div class="settings-card">
      <h3>${icon('save')} גיבוי ושחזור</h3>
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        קובץ גיבוי יחיד (כולל תמונות באיכות מקור, מסלולים, מעקבים וציוד). ניתן לשחזור בכל מכשיר.
        "גיבוי לדרייב" שולח קובץ שחזור בלי קובצי התמונות (הן שמורות בענן, והקובץ שומר קישור לכל אחת) וטבלת תצפיות לאקסל. תזכורת קופצת פעם בשבוע.
      </p>
      <p style="font-size:.85rem;margin-top:0">${lastDriveBackup() ? `גיבוי אחרון לדרייב: ${fmtDateTime(lastDriveBackup()!)}` : 'עוד לא בוצע גיבוי לדרייב מהמכשיר הזה.'}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-primary" id="s-drive-backup">${icon('drive')} גיבוי לדרייב</button>
        <button class="btn" id="s-backup">${icon('download')} הורדת קובץ גיבוי מלא</button>
        <label class="btn" style="cursor:pointer">${icon('upload')} שחזור מקובץ גיבוי
          <input type="file" id="s-restore" accept=".json,.txt,application/json,text/plain" hidden>
        </label>
      </div>
    </div>

    <div class="settings-card">
      <h3>${icon('upload')} ייבוא תצפיות מ-CSV</h3>
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        קובץ CSV עם עמודות כמו מין / תאריך ושעה / מיקום / כמות / תגיות / הערות —
        כל שורה הופכת לתצפית חדשה. מינים חדשים נוספים אוטומטית לרשימת המינים.
      </p>
      <label class="btn" style="cursor:pointer">${icon('upload')} בחירת קובץ CSV
        <input type="file" id="s-csv-import" accept=".csv,text/csv" hidden>
      </label>
    </div>
  `;
}

function wireSync(): void {
  qs(container, '#s-fb-save').addEventListener('click', () => void onSaveFirebaseSync());
  qs(container, '#s-backup').addEventListener('click', () => void onBackup());
  qs(container, '#s-drive-backup').addEventListener('click', () => openDriveBackup());
  input(container, '#s-restore').addEventListener('change', (e) => void onRestore(e));
  input(container, '#s-csv-import').addEventListener('change', (e) => void onImportCsv(e));
  container.querySelector('#s-fb-resync')?.addEventListener('click', () => void onForceResync());
  container.querySelector('#s-fb-retry-media')?.addEventListener('click', () => void onRetryMediaUploads());
  container.querySelector('#s-fb-pull-media')?.addEventListener('click', () => void onPullAllMedia());
  container.querySelector('#s-fb-pull-gallery')?.addEventListener('click', () => void onPullMissingGalleryPhotos());
  container.querySelector('#s-fb-repair-links')?.addEventListener('click', () => void onRepairImageLinks());

  unsubStatus = onFirebaseSyncStatus((s) => {
    const el = container.querySelector<HTMLElement>('#s-fb-status');
    if (!el) return;
    el.textContent = fbStatusText(s);
    const isErr = s.state === 'error' || (s.state === 'offline' && !s.pending);
    el.className = 'settings-status ' + (s.state === 'idle' ? 'ok' : isErr ? 'err' : '');
  });
}

/* ---------- התראות ---------- */

function notificationsHtml(notifSupported: boolean, notifPermission: NotifPermission, notifEnabled: boolean, notifMigration: boolean, notifOnThisDay: boolean, notifInactivity: boolean): string {
  return `
    <div class="settings-card">
      ${!notifSupported ? `
        <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
          הדפדפן או המכשיר הזה אינו תומך בהתראות.
        </p>` : `
        <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
          ${isNativeApp()
            ? 'תזכורות שהטלפון מתזמן מראש ומציג גם כשהאפליקציה סגורה. ההגדרה נשמרת בטלפון זה בלבד.'
            : 'התראות מקומיות בלבד — נבדקות ומוצגות רק כשהאפליקציה נפתחת במכשיר זה, ללא שרת דחיפה מרוחק. ההגדרה נשמרת במכשיר זה בלבד ואינה מסתנכרנת.'}
        </p>
        <label class="notif-toggle-row">
          <span>הפעלת התראות</span>
          <input type="checkbox" id="s-notif-enabled" ${notifEnabled && notifPermission === 'granted' ? 'checked' : ''}>
        </label>
        ${notifPermission === 'denied' ? `
          <p class="settings-status err">החסימה נעשתה ברמת הדפדפן — יש לאשר התראות עבור האתר בהגדרות הדפדפן/המכשיר ולרענן.</p>` : ''}
        <div id="s-notif-sub" ${notifEnabled && notifPermission === 'granted' ? '' : 'hidden'}>
          <label class="notif-toggle-row">
            <span>תזכורות עונות נדידה</span>
            <input type="checkbox" id="s-notif-migration" ${notifMigration ? 'checked' : ''}>
          </label>
          <label class="notif-toggle-row">
            <span>תזכורות "בתאריך הזה" (תצפיות משנים קודמות)</span>
            <input type="checkbox" id="s-notif-on-this-day" ${notifOnThisDay ? 'checked' : ''}>
          </label>
          <label class="notif-toggle-row">
            <span>תזכורת "לא תיעדתם זמן מה" (7 ימים ללא תצפית)</span>
            <input type="checkbox" id="s-notif-inactivity" ${notifInactivity ? 'checked' : ''}>
          </label>
        </div>`}
    </div>
    ${isNativeApp() ? `
    <div class="settings-card" id="s-nearby">בודק...</div>
    <div class="settings-card">
      <h3>${icon('check')} בדיקת התראות ומסלול</h3>
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">מה הטלפון מאפשר לאפליקציה. כל שורה עם ✗ או ⚠ עלולה לעצור התראות או הקלטת מסלול ברקע.</p>
      <div id="s-diag" class="diag-list">בודק...</div>
      <p class="settings-status" id="s-diag-result" hidden></p>
      <div class="modal-actions" style="justify-content:flex-start">
        <button type="button" class="btn" id="s-diag-test-notif">שליחת התראת בדיקה</button>
        <button type="button" class="btn" id="s-diag-test-track">בדיקת הקלטת מסלול (20 שניות)</button>
      </div>
    </div>` : ''}
  `;
}

/* ---------- ווידג'טים (Android app) ---------- */

/** Each widget with a button that asks the home screen to add it — also
 * when the phone's own widget list doesn't show it. */
async function renderWidgetsCard(): Promise<void> {
  const box = container.querySelector<HTMLElement>('#s-widgets');
  if (!box) return;
  let info: Awaited<ReturnType<typeof widgetProviders>>;
  try { info = await widgetProviders(); } catch (err) {
    box.textContent = `לא הצלחתי לבדוק: ${(err as Error).message}`;
    return;
  }
  box.innerHTML = `
    <h3>${icon('grid')} ווידג'טים למסך הבית</h3>
    <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
      ${info.canPin ? 'לחיצה על "הוספה" מבקשת מהטלפון להוסיף את הווידג\'ט למסך הבית. אחרי שמאשרים אפשר להזיז אותו ולשנות את גודלו בלחיצה ארוכה.' : 'הטלפון לא מאפשר לאפליקציה להוסיף ווידג\'טים בעצמה. מוסיפים אותם בלחיצה ארוכה על מסך הבית ← ווידג\'טים ← יומן צפרות.'}
    </p>
    <div class="diag-list">
      ${WIDGET_KINDS.map((w) => {
        const known = info.known.includes(w.kind);
        const placed = info.placed[w.kind] || 0;
        return `
        <div class="diag-row ${known ? 'diag-ok' : 'diag-warn'}">
          <span class="diag-text"><strong>${w.title}</strong><br><span class="hint">${w.desc}${placed ? ` · על המסך: ${placed}` : ''}${known ? '' : ' · הטלפון עוד לא מכיר אותו — הפעלה מחדש של הטלפון אמורה לעזור'}</span></span>
          ${info.canPin ? `<button type="button" class="btn btn-sm btn-primary" data-pin="${w.kind}">הוספה</button>` : ''}
        </div>`;
      }).join('')}
    </div>
    <p class="hint">הטלפון מכיר ${info.known.length} מתוך ${WIDGET_KINDS.length} הווידג'טים.</p>`;
  box.querySelector('.diag-list')!.addEventListener('click', (e) => {
    const kind = (e.target as HTMLElement).closest<HTMLElement>('[data-pin]')?.dataset.pin as WidgetKind | undefined;
    if (!kind) return;
    void pinWidget(kind).then((r) => {
      if (!r.ok) toast('הטלפון לא אישר הוספה מהאפליקציה — אפשר להוסיף בלחיצה ארוכה על מסך הבית', true, 6000);
      else refreshWidgets();
    });
  });
}

type DiagFix = 'notif-permission' | 'notifications' | 'location' | 'battery' | 'alarms' | 'promoted';

/** The Android app's checklist (above): each line ✓ / ✗ / ⚠ with a fix button. */
async function renderDiagnostics(): Promise<void> {
  const box = container.querySelector<HTMLElement>('#s-diag');
  if (!box) return;
  let d: TrackerDiagnostics;
  try { d = await trackerDiagnostics(); } catch (err) {
    box.textContent = `לא הצלחתי לבדוק: ${(err as Error).message}`;
    return;
  }
  const off = (id: string): boolean => d.channels[id] === 0;
  const row = (state: 'ok' | 'bad' | 'warn', text: string, fix?: DiagFix, fixLabel = 'תיקון'): string => `
    <div class="diag-row diag-${state}">
      <span class="diag-mark">${state === 'ok' ? '✓' : state === 'bad' ? '✗' : '⚠'}</span>
      <span class="diag-text">${text}</span>
      ${fix && state !== 'ok' ? `<button type="button" class="btn btn-sm" data-diag-fix="${fix}">${fixLabel}</button>` : ''}
    </div>`;
  const t = d.tracker;
  box.innerHTML = [
    row(d.notificationsEnabled ? 'ok' : 'bad', d.notificationsEnabled ? 'התראות מאושרות לאפליקציה' : 'התראות חסומות לאפליקציה — שום התראה לא תופיע, גם לא של הקלטת המסלול', 'notif-permission', 'לאישור'),
    row(off('observation-live') || off('reminders-popup') ? 'bad' : 'ok',
      off('observation-live') || off('reminders-popup')
        ? `סוג התראה כבוי בטלפון: ${[off('observation-live') && '"תצפית פתוחה ומסלול"', off('reminders-popup') && '"תזכורות"'].filter(Boolean).join(', ')}`
        : 'כל סוגי ההתראות פעילים', 'notifications', 'להגדרות'),
    ...(d.sdk >= 36 ? [row(d.promotedAllowed ? 'ok' : 'warn', d.promotedAllowed ? 'עדכונים חיים מאושרים — תצפית פתוחה מוצגת בראש המסך' : 'עדכונים חיים (Live Updates) כבויים — התצפית הפתוחה לא תוצג בראש המסך', 'promoted', 'להפעלה')] : []),
    row(d.location ? 'ok' : 'bad', d.location ? 'הרשאת מיקום מאושרת' : 'אין הרשאת מיקום — המסלול לא יוקלט', 'location', 'לאישור'),
    row(d.batteryUnrestricted ? 'ok' : 'warn', d.batteryUnrestricted ? 'סוללה: ללא הגבלה' : `סוללה: מוגבלת — ${d.manufacturer.toLowerCase() === 'samsung' ? 'בסמסונג זה ' : ''}עלול לעצור הקלטה ארוכה ברקע`, 'battery', 'לשחרור'),
    row(d.exactAlarms ? 'ok' : 'warn', d.exactAlarms ? 'תזכורות בזמן מדויק' : 'תזכורות עלולות להגיע באיחור של כמה דקות', 'alarms', 'לאישור'),
    row(t.running ? 'ok' : 'warn', t.running
      ? `מסלול מוקלט עכשיו: ${t.count} נקודות, ${fmtDistance(t.distance)}`
      : 'לא מוקלט מסלול כרגע (מוקלט כשטופס "תצפית חדשה" פתוח או כשתצפית פתוחה)'),
    ...(d.lastError ? [row('bad', `ההקלטה האחרונה לא הצליחה להתחיל: ${escapeHtml(d.lastError)}`)] : []),
    `<p class="hint">אנדרואיד ${d.sdk} · גרסה ${__APP_VERSION__ || '—'}</p>`,
  ].join('');
}

function showDiagResult(text: string): void {
  const el = container.querySelector<HTMLElement>('#s-diag-result');
  if (!el) return;
  el.textContent = text;
  el.hidden = false;
}

async function onDiagFix(fix: DiagFix): Promise<void> {
  if (fix === 'notif-permission') {
    if ((await requestPermission()) !== 'granted') await openPhoneSettings('notifications');
  } else if (fix === 'location') {
    if (!(await ensureTrackerPermission())) await openPhoneSettings('app');
  } else {
    await openPhoneSettings(fix);
  }
  void renderDiagnostics();
}

function wireDiagnostics(): void {
  if (!container.querySelector('#s-diag')) return;
  void renderDiagnostics();
  container.querySelector('#s-diag')!.addEventListener('click', (e) => {
    const fix = (e.target as HTMLElement).closest<HTMLElement>('[data-diag-fix]')?.dataset.diagFix as DiagFix | undefined;
    if (fix) void onDiagFix(fix);
  });
  container.querySelector('#s-diag-test-notif')?.addEventListener('click', () => {
    void LocalNotifications.schedule({ notifications: [{
      id: 2999, title: 'בדיקה מיומן הצפרות', body: 'אם רואים את זה — ההתראות עובדות.',
      channelId: 'reminders-popup', smallIcon: 'ic_stat_birds',
    }] })
      .then(() => new Promise((r) => setTimeout(r, 1500)))
      .then(() => trackerDiagnostics())
      .then((d) => showDiagResult(d.shown.includes(2999)
        ? '✓ התראת הבדיקה מוצגת בשורת ההתראות של הטלפון.'
        : '✗ התראת הבדיקה נשלחה אבל הטלפון לא מציג אותה.'))
      .catch((err: unknown) => showDiagResult(`✗ ההתראה נכשלה: ${(err as Error).message}`));
  });
  container.querySelector('#s-diag-test-track')?.addEventListener('click', () => {
    void (async () => {
      const st = await trackerStatus();
      if (st.running) { toast('כבר מוקלט מסלול — ההתראה שלו אמורה להופיע למעלה'); return; }
      if (!(await startTracker('__test__', 'בדיקת הקלטת מסלול', 'הבדיקה תיעצר לבד בעוד 20 שניות'))) { toast('אין הרשאת מיקום', true); return; }
      showDiagResult('הקלטת בדיקה התחילה — בודק את ההתראה שלה...');
      setTimeout(() => {
        void trackerDiagnostics().then((d) => {
          void renderDiagnostics();
          showDiagResult(d.shown.includes(TRACKING_NOTIFICATION_ID)
            ? `✓ הקלטת המסלול רצה וההתראה שלה מוצגת (${d.tracker.count} נקודות עד עכשיו). הבדיקה תיעצר לבד.`
            : d.tracker.running
              ? '✗ ההקלטה רצה אבל הטלפון לא מציג את ההתראה שלה.'
              : `✗ ההקלטה לא התחילה${d.lastError ? `: ${d.lastError}` : ''}.`);
        });
      }, 4000);
      setTimeout(() => { void stopTracker().then(() => clearTracker()).then(() => renderDiagnostics()); }, 20000);
    })().catch((err: unknown) => toast(`הבדיקה נכשלה: ${(err as Error).message}`, true, 7000));
  });
  // back from the phone's settings — show the new state
  const onVisible = (): void => {
    if (!document.body.contains(container.querySelector('#s-diag'))) { document.removeEventListener('visibilitychange', onVisible); return; }
    if (document.visibilityState === 'visible') { void renderDiagnostics(); void renderNearbyCard(); }
  };
  document.addEventListener('visibilitychange', onVisible);
}

/** "התראה ליד אתר צפרות" (lib/nearby-sites.ts). */
async function renderNearbyCard(): Promise<void> {
  const box = container.querySelector<HTMLElement>('#s-nearby');
  if (!box) return;
  let st: NearbyStatus;
  try { st = await nearbyStatus(); } catch (err) {
    box.textContent = `לא זמין: ${(err as Error).message}`;
    return;
  }
  const radii = [500, 1000, 2000];
  box.innerHTML = `
    <h3>${icon('pin')} התראה ליד אתר צפרות</h3>
    <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">כשמגיעים קרוב למקום שבו כבר דיווחתם על תצפית, קופצת התראה: "אתה ליד …", עם מה שנצפה שם ומתי הייתם שם לאחרונה. עובד גם כשהאפליקציה סגורה. אותו מקום לא יזכיר שוב לפני שעברו 12 שעות.</p>
    <label class="notif-toggle-row">
      <span>התראה כשאני ליד אתר צפרות</span>
      <input type="checkbox" id="s-nearby-on" ${st.enabled ? 'checked' : ''}>
    </label>
    <div class="field" ${st.enabled ? '' : 'hidden'} id="s-nearby-more">
      <label for="s-nearby-radius">מרחק</label>
      <select id="s-nearby-radius">
        ${radii.map((r) => `<option value="${r}"${Math.round(st.radius) === r ? ' selected' : ''}>${r < 1000 ? `${r} מ'` : `${r / 1000} ק"מ`}</option>`).join('')}
      </select>
      <div class="diag-list" style="margin-top:10px">
        <div class="diag-row ${st.permission ? 'diag-ok' : 'diag-bad'}">
          <span class="diag-mark">${st.permission ? '✓' : '✗'}</span>
          <span class="diag-text">${st.permission ? 'מיקום "כל הזמן" מאושר' : 'צריך לאשר מיקום "כל הזמן" (גם כשהאפליקציה סגורה)'}</span>
          ${st.permission ? '' : '<button type="button" class="btn btn-sm" id="s-nearby-perm">לאישור</button>'}
        </div>
        <div class="diag-row ${st.registered ? 'diag-ok' : 'diag-warn'}">
          <span class="diag-mark">${st.registered ? '✓' : '⚠'}</span>
          <span class="diag-text">${st.registered ? `במעקב: ${Math.min(st.registered, st.sites)} מתוך ${st.sites} אתרים (הקרובים אליך)` : st.error ? `המעקב לא הופעל: ${escapeHtml(st.error)}` : `${st.sites} אתרים — המעקב יופעל אחרי אישור המיקום`}</span>
        </div>
      </div>
      ${st.muted ? `<button type="button" class="btn btn-sm" id="s-nearby-unmute">להזכיר שוב על ${st.muted} מקומות שהושתקו</button>` : ''}
    </div>`;
  box.querySelector('#s-nearby-on')!.addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    void (async () => {
      await configureNearby({ enabled: on });
      if (on) {
        await syncNearbySites(true);
        const now = await nearbyStatus();
        if (!now.permission) await requestNearbyPermission();
      }
      await renderNearbyCard();
    })();
  });
  box.querySelector('#s-nearby-radius')?.addEventListener('change', (e) => {
    void configureNearby({ radius: Number((e.target as HTMLSelectElement).value) }).then(() => renderNearbyCard());
  });
  box.querySelector('#s-nearby-perm')?.addEventListener('click', () => {
    void requestNearbyPermission().then(() => syncNearbySites(true)).then(() => renderNearbyCard());
  });
  box.querySelector('#s-nearby-unmute')?.addEventListener('click', () => {
    void configureNearby({ clearMuted: true }).then(() => { toast('כל המקומות יזכירו שוב'); return renderNearbyCard(); });
  });
}

function wireNotifications(): void {
  wireDiagnostics();
  void renderNearbyCard();
  container.querySelector('#s-notif-enabled')?.addEventListener('change', (e) => void onNotifEnabledChange(e));
  container.querySelector('#s-notif-migration')?.addEventListener('change', (e) => {
    void setMigrationEnabled((e.target as HTMLInputElement).checked);
  });
  container.querySelector('#s-notif-on-this-day')?.addEventListener('change', (e) => {
    void setOnThisDayEnabled((e.target as HTMLInputElement).checked);
  });
  container.querySelector('#s-notif-inactivity')?.addEventListener('change', (e) => {
    void setInactivityEnabled((e.target as HTMLInputElement).checked);
  });
}

/* ---------- ייבוא תמונות ---------- */

function photosHtml(): string {
  return `
    <div class="settings-card">
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        בוחרים כמה תמונות בבת אחת — האפליקציה מזהה את תאריך הצילום (מתוך נתוני
        התמונה, ואם אין — מתאריך הקובץ) ומשייכת אוטומטית כל תמונה לתצפית הקרובה
        אליה ביותר בזמן. אפשר לשנות שיוך לכל תמונה או לדלג עליה לפני האישור.
        התמונות מצורפות למין הראשון שנרשם בתצפית.
      </p>
      <label class="btn btn-primary" style="cursor:pointer">${icon('upload')} בחירת תמונות
        <input type="file" id="s-photo-import-input" accept="image/*" multiple hidden>
      </label>
      <div class="photo-import-list" id="s-photo-import-list"></div>
      <button type="button" class="btn btn-primary" id="s-photo-import-confirm" style="margin-top:10px" hidden>${icon('save')} ייבוא תמונות</button>
    </div>
  `;
}

function wirePhotos(): void {
  input(container, '#s-photo-import-input').addEventListener('change', (e) => void onPhotoImportFilesChosen(e));
  qs(container, '#s-photo-import-list').addEventListener('change', (e) => onPhotoImportSelectChange(e));
  qs(container, '#s-photo-import-list').addEventListener('click', (e) => onPhotoImportRemoveClick(e));
  qs(container, '#s-photo-import-confirm').addEventListener('click', () => void onPhotoImportConfirm());
  photoImportRows = [];
  photoImportObsCache = [];
}

/* ---------- קבצים (דוחות תצפית + קבצים חיצוניים) ---------- */

function filesHtml(): string {
  return `
    <div class="settings-card">
      <h3>${icon('folder')} תיקיית דוחות תצפית</h3>
      <p class="hint" style="margin-top:0">
        כל ייצוא PDF של תצפיות (בודדת או מרובות, מכל מסך באפליקציה) נשמר כאן
        אוטומטית — כדי שתוכל להוריד אותו שוב בכל זמן, בלי להפיק אותו מחדש.
      </p>
      <div class="files-list" id="s-report-files"></div>
    </div>
    <div class="settings-card">
      <h3>${icon('folder')} קבצים חיצוניים</h3>
      <p class="hint" style="margin-top:0">קבצי PDF שהעליתם בעצמכם, לשמירה נוחה במקום אחד בתוך האפליקציה.</p>
      <label class="btn btn-sm" style="cursor:pointer">
        ${icon('upload')} העלאת קובץ PDF
        <input type="file" id="s-external-upload" accept="application/pdf" multiple hidden>
      </label>
      <div class="files-list" id="s-external-files" style="margin-top:10px"></div>
    </div>
  `;
}

function wireFiles(): void {
  void renderFilesList('#s-report-files', 'report');
  void renderFilesList('#s-external-files', 'external');
  qs(container, '#s-external-upload').addEventListener('change', (e) => void onExternalFilesChosen(e));
  qs(container, '#s-report-files').addEventListener('click', (e) => void onFileRowClick(e, 'report'));
  qs(container, '#s-external-files').addEventListener('click', (e) => void onFileRowClick(e, 'external'));
}

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

async function renderFilesList(selector: string, kind: 'report' | 'external'): Promise<void> {
  const el = container.querySelector<HTMLElement>(selector);
  if (!el) return;
  const files = await listFiles(kind);
  el.innerHTML = files.length
    ? files.map((f) => `
      <div class="file-row" data-id="${escapeHtml(f.id)}">
        <span class="file-row-name" title="${escapeHtml(f.name)}">${icon('document')} ${escapeHtml(f.name)}</span>
        <span class="file-row-meta">${fmtDateTime(f.createdAt)} · <span dir="ltr">${fmtBytes(f.blob?.size ?? 0)}</span></span>
        <button type="button" class="btn btn-icon file-view" title="צפייה" aria-label="צפייה">${icon('eye')}</button>
        <button type="button" class="btn btn-icon file-download" title="הורדה" aria-label="הורדה">${icon('download')}</button>
        <button type="button" class="btn btn-icon file-del" title="מחיקה" aria-label="מחיקה">${icon('trash')}</button>
      </div>`).join('')
    : `<p class="hint" style="padding:10px 0">${kind === 'report' ? 'עדיין לא הופק אף דו"ח תצפית.' : 'אין קבצים חיצוניים עדיין.'}</p>`;
}

async function onExternalFilesChosen(e: Event): Promise<void> {
  const fileInput = e.target as HTMLInputElement;
  const files = fileInput.files;
  if (files) {
    for (const file of Array.from(files)) {
      const createdAt = new Date().toISOString();
      await saveFile({
        id: crypto.randomUUID(), name: file.name, kind: 'external',
        mime: file.type || 'application/pdf', blob: file, createdAt, updatedAt: createdAt,
      });
    }
  }
  fileInput.value = '';
  await renderFilesList('#s-external-files', 'external');
  toast('הקובץ הועלה ✓');
}

async function onFileRowClick(e: Event, kind: 'report' | 'external'): Promise<void> {
  const target = e.target as HTMLElement;
  const row = target.closest<HTMLElement>('.file-row');
  if (!row) return;
  const id = row.dataset.id!;
  if (target.closest('.file-view')) {
    const file = await getFile(id);
    if (!file?.blob) return;
    // No `download` attribute — opening the blob URL in a new tab lets the
    // browser's own PDF viewer show it, instead of just saving to disk. The
    // app has no tabs: there the phone's share sheet offers a viewer instead.
    if (isNativeApp()) await shareOrDownload(file.blob, file.name);
    else window.open(URL.createObjectURL(file.blob), '_blank');
    return;
  }
  if (target.closest('.file-download')) {
    const file = await getFile(id);
    if (!file?.blob) return;
    await shareOrDownload(file.blob, file.name);
    return;
  }
  if (target.closest('.file-del')) {
    const name = row.querySelector('.file-row-name')?.textContent?.trim() || '';
    if (!(await confirmDialog(`למחוק את "${name}"?`, 'מחיקה'))) return;
    await deleteFile(id);
    await renderFilesList(kind === 'report' ? '#s-report-files' : '#s-external-files', kind);
    toast('הקובץ נמחק');
  }
}

/* ---------- ניהול רשימות (מינים / מיקומים / תגיות) ---------- */

function listsHtml(): string {
  return `
    <div class="settings-card">
      <h3>${icon('bird')} ניהול רשימת המינים</h3>
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        הרשימה המוצעת בטופס התצפית ובטאב "מינים". מחיקת מין מסירה אותו מהרשימה בלבד —
        תצפיות קיימות שכבר תיעדו אותו אינן נפגעות.
      </p>
      <div class="add-species-row">
        <input type="text" id="s-sp-new" placeholder="הוספת מין חדש לרשימה...">
        <button class="btn" id="s-sp-add">${icon('plus')} הוספה</button>
      </div>
      <div class="dupe-toolbar">
        <button type="button" class="btn btn-sm" id="s-sp-find-dupes">${icon('search')} איתור כפילויות</button>
        <button type="button" class="btn btn-sm btn-primary" id="s-sp-merge-all" hidden>${icon('layers')} מיזוג הכל</button>
        <button type="button" class="btn btn-sm btn-primary" id="s-sp-merge-selected" hidden>${icon('layers')} מיזוג הנבחרים (<span id="s-sp-sel-count">0</span>)</button>
      </div>
      <input type="search" id="s-sp-search" class="filter-search" style="width:100%;margin-bottom:8px" placeholder="חיפוש חופשי ברשימת המינים...">
      <div class="dupe-list" id="s-species-dupes"></div>
      <div class="species-list" id="s-species-list"></div>
    </div>

    <div class="settings-card">
      <h3>${icon('pin')} ניהול רשימת המיקומים</h3>
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        מיקומים שמורים עם קואורדינטות קבועות, נבחרות על המפה — בחירת מיקום שמור
        בטופס תצפית חדשה תמלא את הקואורדינטות אוטומטית ותנעל אותן מפני שינוי.
        מחיקת מיקום מהרשימה אינה פוגעת בתצפיות קיימות — הן שומרות את השם
        והקואורדינטות שכבר נרשמו בהן, רק שהמיקום לא יינעל יותר אוטומטית בעריכה עתידית.
      </p>
      <div class="loc-add-row">
        <input type="text" id="s-loc-name" placeholder="שם מיקום חדש...">
        <button type="button" class="btn location-pin-btn" id="s-loc-pick">
          ${icon('pin')} <span id="s-loc-pick-label">בחירת מיקום על המפה</span>
        </button>
        <button class="btn" id="s-loc-add">${icon('plus')} הוספה</button>
      </div>
      <div class="dupe-toolbar">
        <button type="button" class="btn btn-sm" id="s-loc-find-dupes">${icon('search')} איתור כפילויות</button>
        <button type="button" class="btn btn-sm btn-primary" id="s-loc-merge-all" hidden>${icon('layers')} מיזוג הכל</button>
        <button type="button" class="btn btn-sm btn-primary" id="s-loc-merge-selected" hidden>${icon('layers')} מיזוג הנבחרים (<span id="s-loc-sel-count">0</span>)</button>
      </div>
      <input type="search" id="s-loc-search" class="filter-search" style="width:100%;margin-bottom:8px" placeholder="חיפוש חופשי ברשימת המיקומים...">
      <div class="dupe-list" id="s-location-dupes"></div>
      <div class="species-list" id="s-location-list"></div>
      <button class="btn btn-sm" id="s-loc-seed" style="margin-top:10px">${icon('refresh')} ייבוא מיקומים מהתצפיות הקיימות</button>
    </div>

    <div class="settings-card">
      <h3>${icon('logo')} ניהול תגיות</h3>
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        תגיות מוצגות ככרטיסייה צבעונית על כל תצפית, ואפשר לשייך כמה תגיות
        לאותה תצפית. שינוי שם תגית (עריכה) מעדכן אותה בכל התצפיות שכבר
        משתמשות בה; מחיקה מסירה אותה מהרשימה בלבד — תצפיות קיימות אינן נפגעות.
      </p>
      <div class="tag-new-row">
        <input type="text" id="s-tag-new-name" placeholder="שם התגית...">
        <input type="color" id="s-tag-new-color" value="#2e7d32" title="צבע">
        <button class="btn" id="s-tag-add">${icon('plus')} הוספה</button>
      </div>
      <div id="s-tag-new-icon">${tagIconPickerHtml()}</div>
      <input type="search" id="s-tag-search" class="filter-search" style="width:100%;margin-bottom:8px" placeholder="חיפוש חופשי ברשימת התגיות...">
      <div class="tag-list" id="s-tag-list"></div>
    </div>

    <div class="settings-card">
      <h3>${icon('bird')} ניהול רשימת הצופים</h3>
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        רשימת צופים נוספים שאפשר לשייך לתצפית (מי עוד היה נוכח), נבחרת בטופס
        התצפית. מחיקת צופה מסירה אותו מהרשימה בלבד — תצפיות קיימות ששייכו
        אותו אינן נפגעות.
      </p>
      <div class="add-species-row">
        <input type="text" id="s-observer-new" placeholder="הוספת צופה חדש לרשימה...">
        <button class="btn" id="s-observer-add">${icon('plus')} הוספה</button>
      </div>
      <input type="search" id="s-observer-search" class="filter-search" style="width:100%;margin-bottom:8px" placeholder="חיפוש חופשי ברשימת הצופים...">
      <div class="species-list" id="s-observer-list"></div>
    </div>
  `;
}

/** A visual grid of the bird-family icons themselves (not just their Hebrew
 * names in a plain <select>) — so choosing one shows what it actually looks
 * like instead of picking blind. */
function tagIconPickerHtml(selected: TagIconName = 'tagGeneric'): string {
  return `
    <div class="tag-icon-picker">
      ${TAG_ICON_NAMES.map((name) => `
        <button type="button" class="tag-icon-opt${name === selected ? ' selected' : ''}" data-icon="${name}" title="${TAG_ICON_LABELS[name]}">
          ${icon(name)}<span>${TAG_ICON_LABELS[name]}</span>
        </button>`).join('')}
    </div>`;
}

function selectedTagIcon(scope: HTMLElement): TagIconName {
  return (scope.querySelector<HTMLElement>('.tag-icon-opt.selected')?.dataset.icon as TagIconName) || 'tagGeneric';
}

function wireTagIconPicker(scope: HTMLElement): void {
  scope.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('.tag-icon-opt');
    if (!btn) return;
    scope.querySelectorAll('.tag-icon-opt').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
  });
}

function wireLists(): void {
  qs(container, '#s-sp-add').addEventListener('click', () => void onAddSpeciesManaged());
  input(container, '#s-sp-new').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void onAddSpeciesManaged(); } });
  qs(container, '#s-species-list').addEventListener('click', (e) => void onSpeciesListClick(e));
  qs(container, '#s-species-list').addEventListener('change', (e) => onSpeciesListSelChange(e));
  speciesSearchQuery = '';
  input(container, '#s-sp-search').addEventListener('input', (e) => {
    speciesSearchQuery = (e.target as HTMLInputElement).value;
    void renderSpeciesManageList();
  });
  void renderSpeciesManageList();

  speciesDupeGroups = [];
  renamingSpecies = null;
  selectedSpeciesNames = new Set();
  qs(container, '#s-sp-find-dupes').addEventListener('click', () => void onFindSpeciesDupes());
  qs(container, '#s-sp-merge-all').addEventListener('click', () => void onMergeAllSpeciesDupes());
  qs(container, '#s-sp-merge-selected').addEventListener('click', () => void onMergeSelectedSpecies());
  qs(container, '#s-species-dupes').addEventListener('click', (e) => void onSpeciesDupesClick(e));

  newLocationCoords = null;
  locationSearchQuery = '';
  qs(container, '#s-loc-add').addEventListener('click', () => void onAddLocationManaged());
  qs(container, '#s-loc-pick').addEventListener('click', () => void onPickLocationForAdd());
  qs(container, '#s-loc-seed').addEventListener('click', () => void onSeedLocations());
  qs(container, '#s-location-list').addEventListener('click', (e) => void onLocationListClick(e));
  qs(container, '#s-location-list').addEventListener('change', (e) => onLocationListSelChange(e));
  input(container, '#s-loc-search').addEventListener('input', (e) => {
    locationSearchQuery = (e.target as HTMLInputElement).value;
    void renderLocationManageList();
  });
  void renderLocationManageList();

  locationDupeGroups = [];
  renamingLocation = null;
  selectedLocationNames = new Set();
  qs(container, '#s-loc-find-dupes').addEventListener('click', () => void onFindLocationDupes());
  qs(container, '#s-loc-merge-all').addEventListener('click', () => void onMergeAllLocationDupes());
  qs(container, '#s-loc-merge-selected').addEventListener('click', () => void onMergeSelectedLocations());
  qs(container, '#s-location-dupes').addEventListener('click', (e) => void onLocationDupesClick(e));

  qs(container, '#s-tag-add').addEventListener('click', () => void onAddTagManaged());
  input(container, '#s-tag-new-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void onAddTagManaged(); } });
  wireTagIconPicker(qs(container, '#s-tag-new-icon'));
  qs(container, '#s-tag-list').addEventListener('click', (e) => void onTagListClick(e));
  renamingTag = null;
  tagSearchQuery = '';
  input(container, '#s-tag-search').addEventListener('input', (e) => {
    tagSearchQuery = (e.target as HTMLInputElement).value;
    void renderTagManageList();
  });
  void renderTagManageList();

  qs(container, '#s-observer-add').addEventListener('click', () => void onAddObserverManaged());
  input(container, '#s-observer-new').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void onAddObserverManaged(); } });
  qs(container, '#s-observer-list').addEventListener('click', (e) => void onObserverListClick(e));
  observerSearchQuery = '';
  input(container, '#s-observer-search').addEventListener('input', (e) => {
    observerSearchQuery = (e.target as HTMLInputElement).value;
    void renderObserverManageList();
  });
  void renderObserverManageList();
}

/* ---------- נעילת דפוס ---------- */

function securityHtml(enabled: boolean): string {
  return `
    <div class="settings-card">
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        נעילת דפוס דורשת ציור דפוס (כמו במסך הנעילה של אנדרואיד) בכל פתיחה של האפליקציה.
        זו הגנה בסיסית מפני מי שמעיין במכשיר או פותח את הקישור — לא הצפנה אמיתית, מאחר שזהו אתר
        סטטי ללא שרת. הדפוס עצמו לא נשמר בשום מקום, רק גיבוב (hash) שלו במכשיר הזה.
      </p>
      <label class="notif-toggle-row">
        <span>הפעלת נעילת דפוס</span>
        <input type="checkbox" id="s-pattern-enabled" ${enabled ? 'checked' : ''}>
      </label>
      ${enabled ? `<button type="button" class="btn btn-sm" id="s-pattern-change" style="margin-top:10px">${icon('lock')} שינוי הדפוס</button>` : ''}
    </div>
  `;
}

async function promptPatternSetupModal(): Promise<boolean> {
  const wrap = document.createElement('div');
  wrap.className = 'pattern-lock-modal';
  const close = showModal(wrap);
  const ok = await renderPatternSetup(wrap, close);
  close();
  return ok;
}

function wireSecurity(): void {
  const checkbox = qs<HTMLInputElement>(container, '#s-pattern-enabled');
  checkbox.addEventListener('change', () => {
    void (async () => {
      if (checkbox.checked) {
        const ok = await promptPatternSetupModal();
        if (!ok) { checkbox.checked = false; return; }
        toast('נעילת הדפוס הופעלה ✓');
      } else {
        if (!(await confirmDialog('לבטל את נעילת הדפוס?', 'ביטול'))) { checkbox.checked = true; return; }
        clearPatternLock();
        toast('נעילת הדפוס בוטלה');
      }
      await activate();
    })();
  });
  container.querySelector('#s-pattern-change')?.addEventListener('click', () => {
    void (async () => {
      if (await promptPatternSetupModal()) toast('הדפוס עודכן ✓');
    })();
  });
}

/* ---------- נתונים מקומיים ---------- */

/* ---------- species packs ---------- */

function packsHtml(): string {
  const on = isTanzaniaEnabled();
  const tz = activeRegion() === 'tz';
  const n = (v: number): string => v.toLocaleString('he-IL');
  return `
    <div class="settings-card">
      <h3 style="margin-top:0">${icon('globe')} טנזניה</h3>
      <p class="hint">
        ${n(TZ_SPECIES_COUNT)} מינים לפי Avibase, בשמות של Clements 2022.
        לכל מין יש דירוג שכיחות (נפוץ מאוד עד נדיר מאוד) לפי מספר הדיווחים עליו ב-eBird מאז 2000, בנפרד למעגל הצפוני (סרנגטי, נגורונגורו, טרנגירה, מניארה, ארושה) ולכל טנזניה. ${n(TZ_NORTHERN_COUNT)} מינים דווחו 100 פעמים ומעלה במעגל הצפוני, והם מוצגים כברירת מחדל.
        ${n(TZ_SHARED_COUNT)} מינים קיימים גם ברשימה הישראלית, ולכן הם מופיעים גם בשם העברי ומשתפים את התצפיות שכבר יש לך. לשאר אין שם עברי מקובל, והם מופיעים בשם האנגלי.
      </p>
      <label class="notif-toggle-row"><span>הפעלת חבילת טנזניה</span><input type="checkbox" id="s-pack-tz" ${on ? 'checked' : ''}></label>
      ${on ? `
        <p class="hint" style="margin:12px 0 6px">רשימה פעילה</p>
        <div>
          <div class="seg-toggle" role="group" aria-label="רשימה פעילה" style="max-width:260px">
            <button type="button" class="seg-btn${tz ? '' : ' active'}" data-region="il">ישראל</button>
            <button type="button" class="seg-btn${tz ? ' active' : ''}" data-region="tz">טנזניה</button>
          </div>
        </div>
        <label class="notif-toggle-row"><span>מעבר אוטומטי לפי המיקום (כשהאפליקציה נפתחת בטנזניה או בישראל)</span><input type="checkbox" id="s-pack-auto" ${isRegionAutoSwitch() ? 'checked' : ''}></label>
        <p class="hint">
          כשטנזניה פעילה, מיני טנזניה מופיעים בלשונית המינים, בטופס התצפית, בעוזר הקולי, בכרטיס "המינים שלי" ובווידג'טים, והשם האנגלי מופיע ראשון.
          תצפיות שנרשמו בטנזניה נספרות בנפרד, והסטטיסטיקה מישראל לא משתנה. אפשר לעבור בין הרשימות גם בראש לשונית המינים.
        </p>` : ''}
    </div>`;
}

function wirePacks(): void {
  qs(container, '#s-pack-tz').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    void setTanzaniaEnabled(on).then(() => { toast(on ? 'חבילת טנזניה הופעלה' : 'חבילת טנזניה כובתה'); void activate(); });
  });
  container.querySelectorAll<HTMLButtonElement>('[data-region]').forEach((b) => b.addEventListener('click', () => {
    void setActiveRegion(b.dataset.region as Region).then(() => void activate());
  }));
  container.querySelector<HTMLInputElement>('#s-pack-auto')?.addEventListener('change', (e) => {
    void setRegionAutoSwitch((e.target as HTMLInputElement).checked);
  });
}

function dataHtml(obsCount: number, version: string): string {
  return `
    <div class="settings-card">
      <p style="font-size:.9rem;color:var(--ink-soft);margin-top:0">
        במכשיר זה שמורות כרגע ${obsCount} תצפיות. ${version ? `· גרסת אפליקציה: v${escapeHtml(version)}` : ''}
      </p>
      <button class="btn btn-danger" id="s-clear">${icon('trash')} מחיקת כל הנתונים</button>
    </div>
  `;
}

function wireData(): void {
  qs(container, '#s-clear').addEventListener('click', () => void onClearData());
}

/* ---------- shared duplicate-group rendering ---------- */

function renderDupeGroups(el: HTMLElement | null, groups: DuplicateGroup[], radioPrefix: string): void {
  if (!el) return;
  if (!groups.length) { el.innerHTML = ''; return; }
  el.innerHTML = groups.map((g, i) => `
    <div class="dupe-group" data-idx="${i}">
      <div class="dupe-names">
        ${g.names.map((n, j) => `
          <label class="dupe-radio">
            <input type="radio" name="${radioPrefix}-canon-${i}" value="${escapeHtml(n)}" ${j === 0 ? 'checked' : ''}>
            <span>${escapeHtml(n)}</span>
          </label>`).join('')}
      </div>
      <button type="button" class="btn btn-sm merge-btn" data-idx="${i}">${icon('layers')} מיזוג</button>
    </div>`).join('');
}

function pickedCanonical(dupeListSelector: string, idx: number, group: DuplicateGroup): string {
  const checked = container.querySelector<HTMLInputElement>(
    `${dupeListSelector} .dupe-group[data-idx="${idx}"] input[type="radio"]:checked`,
  );
  return checked?.value || group.names[0];
}

/* ---------- species list management ---------- */

async function renderSpeciesManageList(): Promise<void> {
  const allRows = await listRegionSpeciesRows('il'); // the Israeli list — a species pack isn't managed here
  const q = speciesSearchQuery.trim().toLowerCase();
  const rows = q ? allRows.filter((r) => r.name.toLowerCase().includes(q)) : allRows;
  const el = container.querySelector<HTMLElement>('#s-species-list');
  if (!el) return;
  el.innerHTML = rows.length
    ? rows.map((r) => {
      const isRenaming = renamingSpecies === r.name;
      return `
      <div class="sp-row" data-name="${escapeHtml(r.name)}">
        <input type="checkbox" class="sel" data-name="${escapeHtml(r.name)}" title="בחירה למיזוג" ${selectedSpeciesNames.has(r.name) ? 'checked' : ''}>
        ${isRenaming
          ? `<input type="text" class="rename-input" value="${escapeHtml(r.name)}">`
          : `<span>${escapeHtml(r.name)}</span>`}
        ${isRenaming
          ? `<button type="button" class="rename-save" data-name="${escapeHtml(r.name)}" title="שמירת שם" aria-label="שמירת שם">${icon('check')}</button>
             <button type="button" class="rename-cancel" title="ביטול" aria-label="ביטול">✕</button>`
          : `<button type="button" class="rename" data-name="${escapeHtml(r.name)}" title="שינוי שם / מיזוג" aria-label="שינוי שם / מיזוג">${icon('edit')}</button>`}
        <button type="button" class="sp-edit-details" data-name="${escapeHtml(r.name)}" title="עריכת פרטים ותגית" aria-label="עריכת פרטים ותגית">${icon('document')}</button>
        <button type="button" class="del" data-name="${escapeHtml(r.name)}" title="הסרה מהרשימה" aria-label="הסרה מהרשימה">${icon('trash')}</button>
      </div>`;
    }).join('')
    : `<p class="hint" style="padding:10px 12px">${q ? 'אין מין התואם את החיפוש.' : 'אין מינים ברשימה.'}</p>`;
  if (renamingSpecies) el.querySelector<HTMLInputElement>('.rename-input')?.focus();
  updateSpeciesSelToolbar();
}

function updateSpeciesSelToolbar(): void {
  const btn = container.querySelector<HTMLButtonElement>('#s-sp-merge-selected');
  const countEl = container.querySelector<HTMLElement>('#s-sp-sel-count');
  if (!btn) return;
  btn.hidden = selectedSpeciesNames.size < 2;
  if (countEl) countEl.textContent = String(selectedSpeciesNames.size);
}

async function onAddSpeciesManaged(): Promise<void> {
  const inp = input(container, '#s-sp-new');
  const name = inp.value.trim();
  if (!name) return;
  await addSpecies(name);
  inp.value = '';
  await renderSpeciesManageList();
  toast(`"${name}" נוסף לרשימת המינים`);
}

async function onSpeciesListClick(e: Event): Promise<void> {
  const target = e.target as HTMLElement;
  if (target.closest('.rename')) {
    renamingSpecies = target.closest<HTMLElement>('.rename')!.dataset.name!;
    await renderSpeciesManageList();
    return;
  }
  if (target.closest('.rename-cancel')) {
    renamingSpecies = null;
    await renderSpeciesManageList();
    return;
  }
  if (target.closest('.rename-save')) {
    const oldName = target.closest<HTMLElement>('.rename-save')!.dataset.name!;
    const row = target.closest<HTMLElement>('.sp-row')!;
    const newName = row.querySelector<HTMLInputElement>('.rename-input')!.value.trim();
    renamingSpecies = null;
    if (!newName || newName === oldName) { await renderSpeciesManageList(); return; }
    const n = await mergeSpeciesNames([oldName], newName);
    await renderSpeciesManageList();
    toast(`"${oldName}" מוזג ל-"${newName}" (${n} תצפיות עודכנו)`);
    return;
  }
  const editBtn = target.closest<HTMLElement>('.sp-edit-details');
  if (editBtn) {
    await openSpeciesDetailsEditor(editBtn.dataset.name!);
    return;
  }
  const btn = target.closest<HTMLElement>('.del');
  if (!btn) return;
  const name = btn.dataset.name!;
  if (!(await confirmDialog(`להסיר את "${name}" מרשימת המינים? תצפיות קיימות לא ייפגעו.`, 'הסרה'))) return;
  await deleteSpecies(name);
  await renderSpeciesManageList();
  toast(`"${name}" הוסר מהרשימה`);
}

/* ---------- species duplicate finder / merge ---------- */

async function onFindSpeciesDupes(): Promise<void> {
  speciesDupeGroups = await findDuplicateSpeciesGroups();
  renderSpeciesDupes();
  if (!speciesDupeGroups.length) toast('לא נמצאו כפילויות ברשימת המינים');
}

function renderSpeciesDupes(): void {
  renderDupeGroups(container.querySelector<HTMLElement>('#s-species-dupes'), speciesDupeGroups, 'sp');
  const mergeAllBtn = container.querySelector<HTMLButtonElement>('#s-sp-merge-all');
  if (mergeAllBtn) mergeAllBtn.hidden = speciesDupeGroups.length < 2;
}

async function onSpeciesDupesClick(e: Event): Promise<void> {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.merge-btn');
  if (!btn) return;
  const idx = Number(btn.dataset.idx);
  const group = speciesDupeGroups[idx];
  if (!group) return;
  const canonical = pickedCanonical('#s-species-dupes', idx, group);
  if (!(await confirmDialog(
    `למזג ${group.names.length} וריאציות של אותו מין ל-"${canonical}"? כל התצפיות הרלוונטיות יעודכנו, שאר הפרטים (כמות, הערות, תמונות) לא ייפגעו.`,
    'מיזוג',
  ))) return;
  const n = await mergeSpeciesNames(group.names, canonical);
  toast(`מוזגו ${group.names.length} שמות ל-"${canonical}" (${n} תצפיות עודכנו)`);
  speciesDupeGroups.splice(idx, 1);
  renderSpeciesDupes();
  await renderSpeciesManageList();
}

async function onMergeAllSpeciesDupes(): Promise<void> {
  if (!speciesDupeGroups.length) return;
  if (!(await confirmDialog(
    `למזג את כל ${speciesDupeGroups.length} קבוצות הכפילויות, כל אחת לפי השם שנבחר לה? התצפיות יעודכנו, שאר הפרטים לא ייפגעו.`,
    'מיזוג הכל',
  ))) return;
  let totalObs = 0;
  const groups = speciesDupeGroups.map((g, i) => ({ group: g, canonical: pickedCanonical('#s-species-dupes', i, g) }));
  for (const { group, canonical } of groups) totalObs += await mergeSpeciesNames(group.names, canonical);
  toast(`מוזגו ${groups.length} קבוצות כפילויות (${totalObs} תצפיות עודכנו)`);
  speciesDupeGroups = [];
  renderSpeciesDupes();
  await renderSpeciesManageList();
}

function onSpeciesListSelChange(e: Event): void {
  const target = e.target as HTMLInputElement;
  if (!target.classList.contains('sel')) return;
  const name = target.dataset.name!;
  if (target.checked) selectedSpeciesNames.add(name); else selectedSpeciesNames.delete(name);
  updateSpeciesSelToolbar();
}

/** Merges a group the user assembled by hand (checkboxes), not one the
 * automatic duplicate-finder detected — handed to the same group-picker UI
 * so choosing the canonical name and merging works identically either way. */
async function onMergeSelectedSpecies(): Promise<void> {
  if (selectedSpeciesNames.size < 2) return;
  speciesDupeGroups = [{ key: 'manual', names: [...selectedSpeciesNames] }, ...speciesDupeGroups];
  selectedSpeciesNames = new Set();
  renderSpeciesDupes();
  await renderSpeciesManageList();
  toast('בחרו את השם הנכון בקבוצה למטה ולחצו "מיזוג"');
}

/* ---------- locations list management ---------- */

async function renderLocationManageList(): Promise<void> {
  const allRows = await listLocationRows();
  const q = locationSearchQuery.trim().toLowerCase();
  const rows = q ? allRows.filter((r) => r.name.toLowerCase().includes(q)) : allRows;
  const el = container.querySelector<HTMLElement>('#s-location-list');
  if (!el) return;
  el.innerHTML = rows.length
    ? rows.map((r) => {
      const isRenaming = renamingLocation === r.name;
      const hasCoords = r.lat != null && r.lng != null;
      return `
      <div class="sp-row loc-row" data-name="${escapeHtml(r.name)}">
        <input type="checkbox" class="sel" data-name="${escapeHtml(r.name)}" title="בחירה למיזוג" ${selectedLocationNames.has(r.name) ? 'checked' : ''}>
        ${isRenaming
          ? `<input type="text" class="rename-input" value="${escapeHtml(r.name)}">`
          : `<span class="loc-row-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>`}
        <button type="button" class="btn btn-sm loc-pick-coords${hasCoords ? ' locked' : ''}" data-name="${escapeHtml(r.name)}" title="בחירת מיקום על המפה">
          ${icon('pin')} ${hasCoords ? 'מיקום נקבע' : 'לא נקבע'}
        </button>
        ${isRenaming
          ? `<button type="button" class="rename-save" data-name="${escapeHtml(r.name)}" title="שמירת שם" aria-label="שמירת שם">${icon('check')}</button>
             <button type="button" class="rename-cancel" title="ביטול" aria-label="ביטול">✕</button>`
          : `<button type="button" class="rename" data-name="${escapeHtml(r.name)}" title="שינוי שם" aria-label="שינוי שם">${icon('edit')}</button>`}
        <button type="button" class="del" data-name="${escapeHtml(r.name)}" title="מחיקה" aria-label="מחיקה">${icon('trash')}</button>
      </div>`;
    }).join('')
    : `<p class="hint" style="padding:10px 12px">${q ? 'אין מיקום התואם את החיפוש.' : 'אין מיקומים שמורים.'}</p>`;
  if (renamingLocation) el.querySelector<HTMLInputElement>('.rename-input')?.focus();
  updateLocationSelToolbar();
}

function updateLocationSelToolbar(): void {
  const btn = container.querySelector<HTMLButtonElement>('#s-loc-merge-selected');
  const countEl = container.querySelector<HTMLElement>('#s-loc-sel-count');
  if (!btn) return;
  btn.hidden = selectedLocationNames.size < 2;
  if (countEl) countEl.textContent = String(selectedLocationNames.size);
}

async function onAddLocationManaged(): Promise<void> {
  const nameInp = input(container, '#s-loc-name');
  const name = nameInp.value.trim();
  if (!name) { toast('יש להזין שם מיקום', true); return; }
  await addLocation(name, newLocationCoords?.lat ?? null, newLocationCoords?.lng ?? null);
  nameInp.value = '';
  newLocationCoords = null;
  const label = container.querySelector<HTMLElement>('#s-loc-pick-label');
  if (label) label.textContent = 'בחירת מיקום על המפה';
  await renderLocationManageList();
  toast(`"${name}" נוסף לרשימת המיקומים`);
}

async function onPickLocationForAdd(): Promise<void> {
  const result = await pickLocation(newLocationCoords);
  if (result) {
    newLocationCoords = result;
    const label = container.querySelector<HTMLElement>('#s-loc-pick-label');
    if (label) label.textContent = 'מיקום נבחר על המפה';
  }
}

async function onSeedLocations(): Promise<void> {
  const n = await seedLocationsFromObservations();
  toast(n ? `נוספו ${n} מיקומים מהתצפיות הקיימות` : 'אין מיקומים חדשים לייבוא');
  if (n) await renderLocationManageList();
}

async function onLocationListClick(e: Event): Promise<void> {
  const target = e.target as HTMLElement;
  if (target.closest('.loc-pick-coords')) {
    const name = target.closest<HTMLElement>('.loc-pick-coords')!.dataset.name!;
    const rows = await listLocationRows();
    const row = rows.find((r) => r.name === name);
    const initial = row?.lat != null && row?.lng != null ? { lat: row.lat, lng: row.lng } : null;
    const result = await pickLocation(initial);
    if (result) {
      await updateLocationCoords(name, result.lat, result.lng);
      await renderLocationManageList();
      toast('הקואורדינטות עודכנו');
    }
    return;
  }
  if (target.closest('.rename')) {
    renamingLocation = target.closest<HTMLElement>('.rename')!.dataset.name!;
    await renderLocationManageList();
    return;
  }
  if (target.closest('.rename-cancel')) {
    renamingLocation = null;
    await renderLocationManageList();
    return;
  }
  if (target.closest('.rename-save')) {
    const oldName = target.closest<HTMLElement>('.rename-save')!.dataset.name!;
    const row = target.closest<HTMLElement>('.loc-row')!;
    const newName = row.querySelector<HTMLInputElement>('.rename-input')!.value.trim();
    renamingLocation = null;
    if (!newName || newName === oldName) { await renderLocationManageList(); return; }
    const n = await mergeLocationNames([oldName], newName);
    await renderLocationManageList();
    toast(`"${oldName}" שונה ל-"${newName}" (${n} תצפיות עודכנו)`);
    return;
  }
  const btn = target.closest<HTMLElement>('.del');
  if (!btn) return;
  const name = btn.dataset.name!;
  if (!(await confirmDialog(`למחוק את "${name}" מרשימת המיקומים? תצפיות קיימות ישמרו את השם והקואורדינטות שכבר נרשמו בהן.`, 'מחיקה'))) return;
  await deleteLocation(name);
  await renderLocationManageList();
  toast(`"${name}" נמחק מרשימת המיקומים`);
}

/* ---------- location duplicate finder / merge ---------- */

async function onFindLocationDupes(): Promise<void> {
  locationDupeGroups = await findDuplicateLocationGroups();
  renderLocationDupes();
  if (!locationDupeGroups.length) toast('לא נמצאו כפילויות ברשימת המיקומים');
}

function renderLocationDupes(): void {
  renderDupeGroups(container.querySelector<HTMLElement>('#s-location-dupes'), locationDupeGroups, 'loc');
  const mergeAllBtn = container.querySelector<HTMLButtonElement>('#s-loc-merge-all');
  if (mergeAllBtn) mergeAllBtn.hidden = locationDupeGroups.length < 2;
}

async function onLocationDupesClick(e: Event): Promise<void> {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.merge-btn');
  if (!btn) return;
  const idx = Number(btn.dataset.idx);
  const group = locationDupeGroups[idx];
  if (!group) return;
  const canonical = pickedCanonical('#s-location-dupes', idx, group);
  if (!(await confirmDialog(
    `למזג ${group.names.length} וריאציות של אותו מיקום ל-"${canonical}"? כל התצפיות הרלוונטיות יעודכנו, שאר הפרטים לא ייפגעו. הקואורדינטות הקיימות (של היעד או של אחת הוריאציות) יישמרו.`,
    'מיזוג',
  ))) return;
  const n = await mergeLocationNames(group.names, canonical);
  toast(`מוזגו ${group.names.length} שמות ל-"${canonical}" (${n} תצפיות עודכנו)`);
  locationDupeGroups.splice(idx, 1);
  renderLocationDupes();
  await renderLocationManageList();
}

async function onMergeAllLocationDupes(): Promise<void> {
  if (!locationDupeGroups.length) return;
  if (!(await confirmDialog(
    `למזג את כל ${locationDupeGroups.length} קבוצות הכפילויות, כל אחת לפי השם שנבחר לה? התצפיות יעודכנו, שאר הפרטים לא ייפגעו.`,
    'מיזוג הכל',
  ))) return;
  let totalObs = 0;
  const groups = locationDupeGroups.map((g, i) => ({ group: g, canonical: pickedCanonical('#s-location-dupes', i, g) }));
  for (const { group, canonical } of groups) totalObs += await mergeLocationNames(group.names, canonical);
  toast(`מוזגו ${groups.length} קבוצות כפילויות (${totalObs} תצפיות עודכנו)`);
  locationDupeGroups = [];
  renderLocationDupes();
  await renderLocationManageList();
}

function onLocationListSelChange(e: Event): void {
  const target = e.target as HTMLInputElement;
  if (!target.classList.contains('sel')) return;
  const name = target.dataset.name!;
  if (target.checked) selectedLocationNames.add(name); else selectedLocationNames.delete(name);
  updateLocationSelToolbar();
}

/** Merges a group the user assembled by hand (checkboxes), not one the
 * automatic duplicate-finder detected — handed to the same group-picker UI
 * so choosing the canonical name and merging works identically either way. */
async function onMergeSelectedLocations(): Promise<void> {
  if (selectedLocationNames.size < 2) return;
  locationDupeGroups = [{ key: 'manual', names: [...selectedLocationNames] }, ...locationDupeGroups];
  selectedLocationNames = new Set();
  renderLocationDupes();
  await renderLocationManageList();
  toast('בחרו את השם הנכון בקבוצה למטה ולחצו "מיזוג"');
}

/* ---------- tags management ---------- */

async function renderTagManageList(): Promise<void> {
  const allRows = await listTagRows();
  const q = tagSearchQuery.trim().toLowerCase();
  const rows = q ? allRows.filter((r) => r.name.toLowerCase().includes(q)) : allRows;
  const el = container.querySelector<HTMLElement>('#s-tag-list');
  if (!el) return;
  el.innerHTML = rows.length
    ? rows.map((r) => {
      const isRenaming = renamingTag === r.name;
      return `
      <div class="tag-row" data-name="${escapeHtml(r.name)}">
        <span class="tag-swatch" style="background:${escapeHtml(r.color)}"></span>
        ${isRenaming
          ? `<input type="text" class="rename-input" value="${escapeHtml(r.name)}">
             <input type="color" class="tag-edit-color" value="${escapeHtml(r.color)}" title="צבע">`
          : `<span class="tag-row-name">${escapeHtml(r.name)}</span>`}
        ${isRenaming
          ? `<button type="button" class="rename-save" data-name="${escapeHtml(r.name)}" title="שמירה" aria-label="שמירה">${icon('check')}</button>
             <button type="button" class="rename-cancel" title="ביטול" aria-label="ביטול">✕</button>`
          : `<button type="button" class="rename" data-name="${escapeHtml(r.name)}" title="עריכה" aria-label="עריכה">${icon('edit')}</button>`}
        <button type="button" class="del" data-name="${escapeHtml(r.name)}" title="מחיקה" aria-label="מחיקה">${icon('trash')}</button>
        ${isRenaming ? `<div class="tag-edit-icon">${tagIconPickerHtml(r.icon)}</div>` : ''}
      </div>`;
    }).join('')
    : `<p class="hint" style="padding:10px 12px">${q ? 'אין תגית התואמת את החיפוש.' : 'אין תגיות עדיין.'}</p>`;
  if (renamingTag) el.querySelector<HTMLInputElement>('.rename-input')?.focus();
}

async function onAddTagManaged(): Promise<void> {
  const nameInp = input(container, '#s-tag-new-name');
  const name = nameInp.value.trim();
  if (!name) return;
  const color = input(container, '#s-tag-new-color').value;
  const iconName = selectedTagIcon(qs(container, '#s-tag-new-icon'));
  await addTag(name, color, iconName);
  nameInp.value = '';
  await renderTagManageList();
  toast(`התגית "${name}" נוספה`);
}

async function onTagListClick(e: Event): Promise<void> {
  const target = e.target as HTMLElement;
  const iconOpt = target.closest<HTMLElement>('.tag-icon-opt');
  if (iconOpt) {
    iconOpt.closest('.tag-edit-icon')!.querySelectorAll('.tag-icon-opt').forEach((b) => b.classList.remove('selected'));
    iconOpt.classList.add('selected');
    return;
  }
  if (target.closest('.rename')) {
    renamingTag = target.closest<HTMLElement>('.rename')!.dataset.name!;
    await renderTagManageList();
    return;
  }
  if (target.closest('.rename-cancel')) {
    renamingTag = null;
    await renderTagManageList();
    return;
  }
  if (target.closest('.rename-save')) {
    const oldName = target.closest<HTMLElement>('.rename-save')!.dataset.name!;
    const row = target.closest<HTMLElement>('.tag-row')!;
    const newName = row.querySelector<HTMLInputElement>('.rename-input')!.value.trim();
    const color = row.querySelector<HTMLInputElement>('.tag-edit-color')!.value;
    const iconName = selectedTagIcon(row.querySelector<HTMLElement>('.tag-edit-icon')!);
    renamingTag = null;
    if (!newName) { await renderTagManageList(); return; }
    await updateTag(oldName, newName, color, iconName);
    await renderTagManageList();
    toast(newName === oldName ? `התגית "${oldName}" עודכנה` : `"${oldName}" שונה ל-"${newName}"`);
    return;
  }
  const btn = target.closest<HTMLElement>('.del');
  if (!btn) return;
  const name = btn.dataset.name!;
  if (!(await confirmDialog(`למחוק את התגית "${name}"? תצפיות קיימות לא ייפגעו.`, 'מחיקה'))) return;
  await deleteTag(name);
  await renderTagManageList();
  toast(`התגית "${name}" נמחקה`);
}

/* ---------- ניהול רשימת הצופים (שם בלבד, ללא שינוי שם/מיזוג) ---------- */

async function renderObserverManageList(): Promise<void> {
  const allRows = await listObserverRows();
  const q = observerSearchQuery.trim().toLowerCase();
  const rows = q ? allRows.filter((r) => r.name.toLowerCase().includes(q)) : allRows;
  const el = container.querySelector<HTMLElement>('#s-observer-list');
  if (!el) return;
  el.innerHTML = rows.length
    ? rows.map((r) => `
      <div class="sp-row" data-name="${escapeHtml(r.name)}">
        <span>${escapeHtml(r.name)}</span>
        <button type="button" class="del" data-name="${escapeHtml(r.name)}" title="הסרה מהרשימה" aria-label="הסרה מהרשימה">${icon('trash')}</button>
      </div>`).join('')
    : `<p class="hint" style="padding:10px 12px">${q ? 'אין צופה התואם את החיפוש.' : 'אין צופים ברשימה.'}</p>`;
}

async function onAddObserverManaged(): Promise<void> {
  const nameInp = input(container, '#s-observer-new');
  const name = nameInp.value.trim();
  if (!name) return;
  await addObserver(name);
  nameInp.value = '';
  await renderObserverManageList();
  toast(`הצופה "${name}" נוסף`);
}

async function onObserverListClick(e: Event): Promise<void> {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('.del');
  if (!btn) return;
  const name = btn.dataset.name!;
  if (!(await confirmDialog(`למחוק את "${name}" מרשימת הצופים? תצפיות קיימות לא ייפגעו.`, 'מחיקה'))) return;
  await deleteObserver(name);
  await renderObserverManageList();
  toast(`"${name}" הוסר מרשימת הצופים`);
}

function pickSeg(groupSelector: string, e: Event, apply: (btn: HTMLElement) => void): void {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('.seg-btn');
  if (!btn) return;
  apply(btn);
  qs(container, groupSelector).querySelectorAll('.seg-btn').forEach((el) => {
    el.classList.toggle('active', el === btn);
  });
}

function onPalettePick(e: Event): void {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('.palette-swatch');
  if (!btn) return;
  setPalette(btn.dataset.palette!);
  container.querySelectorAll('.palette-swatch').forEach((el) => el.classList.toggle('active', el === btn));
}
function onFontWeightPick(e: Event): void {
  pickSeg('#s-font-weight-picker', e, (btn) => setFontWeight(btn.dataset.fontWeight as FontWeightId));
}
function onDisplayModePick(e: Event): void {
  pickSeg('#s-display-mode-picker', e, (btn) => setDisplayMode(btn.dataset.displayMode as DisplayModeId));
}

async function onSaveFirebaseSync(): Promise<void> {
  const code = input(container, '#s-fb-code').value.trim();
  const btn = qs<HTMLButtonElement>(container, '#s-fb-save');
  btn.disabled = true;
  try {
    await configureFirebaseSync(code);
    toast(code ? 'קוד המשפחה נשמר — מסתנכרן עם Firebase...' : 'סנכרון Firebase כובה');
  } catch (err) {
    toast('שגיאה בהתחברות ל-Firebase: ' + (err as Error).message, true, 6000);
  } finally {
    btn.disabled = false;
  }
}

async function onForceResync(): Promise<void> {
  if (!(await confirmDialog(
    'לדרוס את רשימות המינים/מיקומים/תגיות במכשיר הזה בערכים מהענן? שינויים מקומיים שטרם עלו לענן עלולים ללכת לאיבוד.',
    'סנכרון מחדש',
  ))) return;
  const btn = qs<HTMLButtonElement>(container, '#s-fb-resync');
  btn.disabled = true;
  try {
    const n = await forceResyncListsFromCloud();
    toast(`הרשימות סונכרנו מחדש (${n.species} מינים, ${n.locations} מיקומים, ${n.tags} תגיות, ${n.observers} צופים, ${n.series} מעקבים)`);
  } catch (err) {
    toast('סנכרון מחדש נכשל: ' + (err as Error).message, true, 6000);
  } finally {
    btn.disabled = false;
  }
}

async function onRetryMediaUploads(): Promise<void> {
  const btn = qs<HTMLButtonElement>(container, '#s-fb-retry-media');
  btn.disabled = true;
  try {
    const n = await retryMediaUploads();
    toast(`הניסיון החוזר הושלם (${n.observations} תצפיות, ${n.files} קבצים, ${n.tracks} מסלולים, ${n.gallery} תמונות גלריה נבדקו)`);
  } catch (err) {
    toast('הניסיון החוזר נכשל: ' + (err as Error).message, true, 6000);
  } finally {
    btn.disabled = false;
  }
}

async function onPullAllMedia(): Promise<void> {
  const btn = qs<HTMLButtonElement>(container, '#s-fb-pull-media');
  btn.disabled = true;
  const original = btn.innerHTML;
  btn.innerHTML = 'מוריד תמונות...';
  try {
    const n = await pullAllObservationMedia();
    toast(n.downloaded ? `הורדו ${n.downloaded} תמונות מ-${n.observations} תצפיות` : 'כל התמונות כבר קיימות במכשיר זה');
  } catch (err) {
    toast('ההורדה נכשלה: ' + (err as Error).message, true, 6000);
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

async function onPullMissingGalleryPhotos(): Promise<void> {
  const btn = qs<HTMLButtonElement>(container, '#s-fb-pull-gallery');
  btn.disabled = true;
  const original = btn.innerHTML;
  btn.innerHTML = 'בודק תמונות חסרות...';
  try {
    const n = await retryMissingGalleryDownloads();
    toast(n ? `הורדו ${n} תמונות גלריה שהיו חסרות` : 'כל תמונות הגלריה כבר קיימות במכשיר זה');
  } catch (err) {
    toast('ההורדה נכשלה: ' + (err as Error).message, true, 6000);
  } finally {
    btn.disabled = false;
    btn.innerHTML = original;
  }
}

async function onRepairImageLinks(): Promise<void> {
  const btn = qs<HTMLButtonElement>(container, '#s-fb-repair-links');
  btn.disabled = true;
  try {
    const n = await repairMissingImageLinks();
    toast(n ? `תוקנו ${n} קישורי תמונות` : 'לא נמצאו קישורי תמונות שבורים לתיקון');
  } catch (err) {
    toast('התיקון נכשל: ' + (err as Error).message, true, 6000);
  } finally {
    btn.disabled = false;
  }
}

/* ---------- notifications ---------- */

async function onNotifEnabledChange(e: Event): Promise<void> {
  const checkbox = e.target as HTMLInputElement;
  const subSection = container.querySelector<HTMLElement>('#s-notif-sub');
  if (!checkbox.checked) {
    await setEnabled(false);
    if (subSection) subSection.hidden = true;
    return;
  }
  const result = await requestPermission();
  if (result !== 'granted') {
    checkbox.checked = false;
    await setEnabled(false);
    if (result === 'denied') {
      toast('הדפדפן חסם התראות עבור האתר — יש לאשר בהגדרות הדפדפן/המכשיר', true, 6000);
    }
    return;
  }
  await setEnabled(true);
  if (subSection) subSection.hidden = false;
  toast('התראות מקומיות הופעלו');
  void checkAndNotify(await listObservations());
}

/* ---------- backup / restore ---------- */

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}

async function onBackup(): Promise<void> {
  toast('מכין קובץ גיבוי...', false, 8000);
  const { blob, observations, photos } = await buildFullBackup();
  await shareOrDownload(new Blob([blob], { type: 'application/json' }), `גיבוי-תצפיות-${new Date().toISOString().slice(0, 10)}.json`);
  toast(`קובץ הגיבוי הורד ✓ (${observations} תצפיות, ${photos} תמונות)`);
}

async function onRestore(e: Event): Promise<void> {
  const fileInput = e.target as HTMLInputElement;
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (!file) return;
  let backup: {
    app?: string; observations?: Observation[]; species?: string[]; locations?: LocationRow[];
    tags?: TagRow[]; projects?: { name: string }[]; // `projects` kept for restoring pre-tags backups
    observers?: ObserverRow[];
    tracks?: ObservationTrack[]; series?: SeriesRow[]; equipment?: EquipmentItem[]; waypoints?: Waypoint[];
    media?: Array<{ id: string; obsId: string; name: string; mime: string; data?: string; remoteId?: string; species?: string; takenAt?: string; takenAtSource?: 'exif' | 'file' }>;
  };
  try {
    backup = JSON.parse(await file.text());
    if (backup.app !== 'birds-journal' || !Array.isArray(backup.observations)) throw new Error();
  } catch { toast('קובץ גיבוי לא תקין', true); return; }
  if (!(await confirmDialog(`לשחזר ${backup.observations!.length} תצפיות מהגיבוי?`, 'שחזור'))) return;
  for (const name of backup.species || []) await addSpecies(name);
  for (const l of backup.locations || []) await addLocation(l.name, l.lat, l.lng);
  for (const t of backup.tags || []) await addTag(t.name, t.color, t.icon);
  // pre-tags backup: each old project becomes a plain generic-icon tag
  for (const p of backup.projects || []) await addTag(p.name, '#2e7d32', 'tagGeneric');
  for (const ob of backup.observers || []) await addObserver(ob.name);
  for (const o of backup.observations!) {
    // migrate older backups that used a single species/quantity per row, or a single `project` instead of `tags`
    const legacy = o as unknown as { species?: string; quantity?: number; project?: string };
    const entries = Array.isArray(o.entries)
      ? o.entries
      : [{ species: legacy.species ?? '', quantity: legacy.quantity ?? 1 }];
    const tagsArr = Array.isArray(o.tags) ? o.tags : (legacy.project ? [legacy.project] : []);
    await putObservationRaw({ ...o, entries, tags: tagsArr, updatedAt: o.updatedAt || new Date().toISOString() });
  }
  for (const t of backup.tracks || []) await putTrackRaw(t);
  for (const sr of backup.series || []) await putSeriesRaw(sr);
  for (const eq of backup.equipment || []) await putEquipmentRaw(eq);
  for (const w of backup.waypoints || []) await putWaypointRaw(w);
  for (const m of backup.media || []) {
    // A backup without photo bytes still carries each photo's cloud link —
    // an empty blob plus remoteId makes the app load it from the cloud.
    if (!m.data && !m.remoteId) continue;
    await saveMedia({
      id: m.id, obsId: m.obsId, name: m.name, mime: m.mime,
      blob: m.data ? await dataUrlToBlob(m.data) : new Blob([], { type: m.mime }),
      ...(m.remoteId ? { remoteId: m.remoteId } : {}),
      ...(m.species ? { species: m.species } : {}),
      ...(m.takenAt ? { takenAt: m.takenAt, takenAtSource: m.takenAtSource } : {}),
    });
  }
  toast('השחזור הושלם ✓');
  await activate();
}

/* ---------- CSV import (bulk-create observations from a spreadsheet) ---------- */

async function onImportCsv(e: Event): Promise<void> {
  const fileInput = e.target as HTMLInputElement;
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (!file) return;
  let rows: string[][];
  try { rows = parseCsv(await file.text()); }
  catch { toast('קריאת הקובץ נכשלה — ודאו שזהו קובץ CSV תקין', true); return; }
  if (rows.length < 2) { toast('הקובץ ריק או חסרה שורת כותרות', true); return; }

  const map: HeaderMap = mapHeaders(rows[0]!);
  if (!('species' in map)) { toast('לא נמצאה עמודת "מין הציפור" בקובץ (species / מין)', true, 5000); return; }

  const known = new Set(await listAllKnownSpecies());
  let imported = 0;
  let newSpecies = 0;
  const val = (r: string[], f: CsvField): string => (map[f] != null ? String(r[map[f]!] ?? '').trim() : '');

  for (const r of rows.slice(1)) {
    const species = val(r, 'species');
    if (!species) continue;
    if (!known.has(species)) { await addSpecies(species); known.add(species); newSpecies++; }
    let lat: number | null = null;
    let lng: number | null = null;
    if (map.coordinates != null) ({ lat, lng } = parseCoordinates(val(r, 'coordinates')));
    if (map.lat != null && val(r, 'lat') !== '') lat = parseFloat(val(r, 'lat'));
    if (map.lng != null && val(r, 'lng') !== '') lng = parseFloat(val(r, 'lng'));
    const tags = val(r, 'tags').split(',').map((t) => t.trim()).filter(Boolean);

    await saveObservation({
      id: crypto.randomUUID(),
      dateTime: parseDateTime(val(r, 'dateTime')) || new Date().toISOString(),
      locationName: val(r, 'locationName'),
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      project: tags[0] || '',
      tags,
      entries: [{ species, quantity: Math.max(1, parseInt(val(r, 'quantity'), 10) || 1) }],
      images: [],
      notes: map.notes != null ? String(r[map.notes] ?? '') : '',
      deleted: false,
      updatedAt: '',
    });
    imported++;
  }
  toast(`יובאו ${imported} תצפיות` + (newSpecies ? ` (נוספו ${newSpecies} מינים חדשים לרשימת המאסטר)` : ''), false, 5000);
  await activate();
}

/* ---------- photo import (match by date to existing observations) ---------- */

function nearestObservation(obsList: Observation[], date: Date): Observation | null {
  let best: Observation | null = null;
  let bestDiff = Infinity;
  for (const o of obsList) {
    const diff = Math.abs(new Date(o.dateTime).getTime() - date.getTime());
    if (diff < bestDiff) { bestDiff = diff; best = o; }
  }
  return best;
}

async function onPhotoImportFilesChosen(e: Event): Promise<void> {
  const fileInput = e.target as HTMLInputElement;
  const files = Array.from(fileInput.files || []);
  fileInput.value = '';
  if (!files.length) return;
  photoImportObsCache = await listObservations();
  if (!photoImportObsCache.length) { toast('אין תצפיות קיימות לשיוך התמונות', true); return; }
  for (const file of files) {
    const exifDate = await readExifDate(file);
    const date = exifDate || new Date(file.lastModified);
    const nearest = nearestObservation(photoImportObsCache, date);
    photoImportRows.push({
      file, date, dateSource: exifDate ? 'exif' : 'file',
      url: URL.createObjectURL(file), obsId: nearest?.id ?? null,
    });
  }
  renderPhotoImportList();
}

function photoCountLabel(n: number): string {
  return n === 1 ? 'תמונה אחת' : `${n} תמונות`;
}
function obsCountLabel(n: number): string {
  return n === 1 ? 'תצפית אחת' : `${n} תצפיות`;
}

function renderPhotoImportList(): void {
  const el = container.querySelector<HTMLElement>('#s-photo-import-list');
  const confirmBtn = container.querySelector<HTMLButtonElement>('#s-photo-import-confirm');
  if (!el || !confirmBtn) return;
  if (!photoImportRows.length) { el.innerHTML = ''; confirmBtn.hidden = true; return; }
  el.innerHTML = photoImportRows.map((r, i) => {
    const sorted = [...photoImportObsCache]
      .sort((a, b) => Math.abs(new Date(a.dateTime).getTime() - r.date.getTime()) - Math.abs(new Date(b.dateTime).getTime() - r.date.getTime()))
      .slice(0, 30);
    return `
      <div class="photo-import-row" data-idx="${i}">
        <img class="photo-import-thumb" src="${r.url}" alt="">
        <div class="photo-import-info">
          <div class="photo-import-date">
            ${escapeHtml(fmtDateTime(r.date.toISOString()))}
            <span class="hint">${r.dateSource === 'exif' ? '(מתוך התמונה)' : '(תאריך קובץ)'}</span>
          </div>
          <select class="photo-import-select">
            <option value="">— לא לצרף —</option>
            ${sorted.map((o) => `
              <option value="${o.id}" ${o.id === r.obsId ? 'selected' : ''}>
                ${escapeHtml(fmtDateTime(o.dateTime))} · ${escapeHtml(o.locationName)}${primarySpecies(o) ? ' · ' + escapeHtml(primarySpecies(o)) : ''}
              </option>`).join('')}
          </select>
        </div>
        <button type="button" class="btn btn-icon photo-import-remove" title="הסרה" aria-label="הסרה">${icon('trash')}</button>
      </div>`;
  }).join('');
  confirmBtn.hidden = false;
  confirmBtn.innerHTML = `${icon('save')} ייבוא ${photoCountLabel(photoImportRows.filter((r) => r.obsId).length)}`;
}

function onPhotoImportSelectChange(e: Event): void {
  const target = e.target as HTMLElement;
  if (!target.classList.contains('photo-import-select')) return;
  const row = target.closest<HTMLElement>('.photo-import-row');
  if (!row) return;
  const idx = Number(row.dataset.idx);
  if (photoImportRows[idx]) photoImportRows[idx].obsId = (target as HTMLSelectElement).value || null;
  const confirmBtn = container.querySelector<HTMLButtonElement>('#s-photo-import-confirm');
  if (confirmBtn) confirmBtn.innerHTML = `${icon('save')} ייבוא ${photoImportRows.filter((r) => r.obsId).length} תמונות`;
}

function onPhotoImportRemoveClick(e: Event): void {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('.photo-import-remove');
  if (!btn) return;
  const row = btn.closest<HTMLElement>('.photo-import-row');
  if (!row) return;
  const idx = Number(row.dataset.idx);
  const removed = photoImportRows.splice(idx, 1)[0];
  if (removed) URL.revokeObjectURL(removed.url);
  renderPhotoImportList();
}

async function onPhotoImportConfirm(): Promise<void> {
  const toImport = photoImportRows.filter((r) => r.obsId);
  if (!toImport.length) { toast('לא נבחרו תצפיות לשיוך', true); return; }
  if (!(await confirmDialog(`לצרף ${photoCountLabel(toImport.length)} לתצפיות שנבחרו?`, 'ייבוא'))) return;
  const touchedObsIds = new Set<string>();
  for (const row of toImport) {
    const obs = await getObservation(row.obsId!);
    if (!obs) continue;
    const mediaId = crypto.randomUUID();
    await saveMedia({
      id: mediaId, obsId: obs.id, name: row.file.name || 'image', mime: row.file.type, blob: row.file,
      takenAt: row.date.toISOString(), takenAtSource: row.dateSource,
    });
    const entries = obs.entries?.length ? obs.entries : [{ species: '', quantity: 1 }];
    entries[0].images = [...(entries[0].images || []), { localId: mediaId, name: row.file.name || 'image' }];
    obs.entries = entries;
    await saveObservation(obs);
    touchedObsIds.add(obs.id);
  }
  for (const r of photoImportRows) URL.revokeObjectURL(r.url);
  photoImportRows = [];
  renderPhotoImportList();
  toast(`יובאו ${photoCountLabel(toImport.length)} ל-${obsCountLabel(touchedObsIds.size)} ✓`);
}

/* ---------- clear ---------- */

async function onClearData(): Promise<void> {
  if (!(await confirmDialog('למחוק את כל התצפיות והתמונות במכשיר זה? מומלץ להוריד גיבוי קודם.', 'מחיקת הכל'))) return;
  await clearAllData();
  toast('כל הנתונים נמחקו');
  await activate();
}
