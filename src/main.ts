/* main.ts — entry point: routing between the views, PWA registration,
 * species seeding, sync bootstrap, and the topbar sync/offline indicator. */

import './styles/app.css';
import { registerSW } from 'virtual:pwa-register';

import { seedSpeciesIfEmpty, onDataChanged, listObservations } from './db/repository';
import { SPECIES_SEED, SPECIES_SEED_VERSION } from './data/species-seed';
import { toast, showModal } from './lib/ui';
import { qs } from './lib/dom';
import { initTheme, toggleLightDark, currentPalette } from './lib/theme';
import { hydrateIcons, icon, type IconName } from './lib/icons';
import { setupWhatsNewButton, unseenChangelog, changelogEntriesHtml, markChangelogSeen, openWhatsNew } from './lib/whats-new';
import { initFirebaseSyncFromSettings, onFirebaseSyncStatus, type FirebaseSyncStatus } from './firebase/firestore-sync';
import { checkAndNotify } from './lib/notifications';
import { refreshTagsCache } from './lib/tags-cache';
import { refreshSpeciesDetailsCache } from './lib/species-details-cache';
import { haptic } from './lib/haptics';
import { isPatternLockEnabled, renderLockScreen } from './lib/pattern-lock';
import { SHARE_TARGET_HASH } from './lib/share-target';
import { startBackgroundSlideshow } from './lib/bg-slideshow';
import { setupBackupReminder } from './lib/backup';
import type { View, ViewParams } from './views/view';

initTheme();

import * as homeView from './views/home';
import * as formView from './views/form';
import * as mapView from './views/map';
import * as tableView from './views/table';
import * as cardsView from './views/cards';
import * as detailView from './views/detail';
import * as speciesView from './views/species';
import * as galleryView from './views/gallery';
import * as settingsView from './views/settings';
import * as seriesView from './views/series';
import { isNativeApp, AppUpdate, apkUrl, latestApkVersion, downloadAndInstall } from './lib/native';
import { checkOta, applyOta, otaReady, confirmOtaStarted } from './lib/ota';
import { setupAppLinks } from './lib/app-links';
import { startWidgetSync, refreshWidgets } from './lib/widgets';
import { loadRegionSettings, startRegionAutoSwitch } from './lib/regions';
import { syncAutoClose } from './lib/auto-close';
import { startNearbySync } from './lib/nearby-sites';

// Calendar is no longer a standalone routable view — it's folded into the
// journal (views/cards.ts) as a display mode, which imports it directly, so
// it isn't registered here at all.
const VIEWS: Record<string, View> = {
  home: homeView,
  form: formView,
  map: mapView,
  table: tableView,
  cards: cardsView,
  detail: detailView,
  species: speciesView,
  gallery: galleryView,
  settings: settingsView,
  series: seriesView,
};

/** Views reachable from the bottom tab bar (order matters). */
const TAB_VIEWS = ['home', 'cards', 'map', 'species', 'gallery'];

/** The universal "root" screen: default landing view, and where the generic
 * top-bar back button and other screens' explicit back actions return to. */
const HOME_VIEW = 'home';

let currentView: string | null = null;
/** How many in-app history entries we've pushed beyond the initial screen —
 * lets goBack() fall back to the home screen instead of leaving the PWA
 * entirely when there's nothing left in our own stack to pop. */
let navDepth = 0;

function mainScrollTop(): number {
  return document.getElementById('main')?.scrollTop ?? 0;
}

interface NavState { view: string; scrollTop: number }

/** All navigation goes through here. `mode` controls how it's recorded in
 * the browser's history:
 *  - 'push' (regular forward navigation, e.g. navigate()): snapshots the
 *    screen being left (so returning to it later restores its scroll
 *    position — each view's own filters/toggles already persist in its
 *    module state) and pushes a fresh entry for the destination.
 *  - 'replace': swaps the current entry in place (used only at boot).
 *  - 'pop': the browser already moved the history pointer (back/forward
 *    button, or an in-app back action via goBack()) — just render the
 *    view the popstate event told us about and restore its saved scroll,
 *    without touching history again. */
async function showView(name: string, params?: ViewParams, mode: 'push' | 'replace' | 'pop' = 'push'): Promise<void> {
  if (!VIEWS[name]) name = HOME_VIEW;

  if (mode === 'push' && currentView) {
    const leavingState: NavState = { view: currentView, scrollTop: mainScrollTop() };
    history.replaceState(leavingState, '', location.hash || `#${currentView}`);
  }

  if (currentView && currentView !== name) VIEWS[currentView]!.deactivate?.();

  currentView = name;
  for (const key of Object.keys(VIEWS)) {
    document.getElementById(`view-${key}`)!.hidden = key !== name;
  }
  document.querySelectorAll<HTMLElement>('.tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.view === name);
  });
  updateChrome(name);

  if (mode === 'push') {
    const enteringState: NavState = { view: name, scrollTop: 0 };
    history.pushState(enteringState, '', `#${name}`);
    navDepth++;
  } else if (mode === 'replace') {
    const enteringState: NavState = { view: name, scrollTop: 0 };
    history.replaceState(enteringState, '', `#${name}`);
  }

  // Always call setParams on push/replace (with {} when no params were given) so a
  // view's stale params from a previous visit (e.g. form.ts's editId) get reset to
  // their defaults instead of silently carrying over into a bare navigation —
  // every view's setParams already treats a missing field as "use the default".
  if (mode !== 'pop' && VIEWS[name]!.setParams) VIEWS[name]!.setParams!(params ?? {});
  await VIEWS[name]!.activate();

  if (mode === 'pop') {
    const savedTop = (history.state as NavState | null)?.scrollTop ?? 0;
    requestAnimationFrame(() => { const main = document.getElementById('main'); if (main) main.scrollTop = savedTop; });
  }
}

/** Top-bar action button (gear → settings / ← back) and the FAB visibility. */
function updateChrome(name: string): void {
  const isTab = TAB_VIEWS.includes(name);
  const action = document.getElementById('nav-action')!;
  action.innerHTML = isTab ? icon('gear', 'icon-lg') : '→';
  action.title = isTab ? 'הגדרות' : 'חזרה';
  const fab = document.getElementById('fab') as HTMLElement;
  fab.hidden = name !== 'cards' && name !== HOME_VIEW;
}

export function navigate(name: string, params?: ViewParams): void {
  void showView(name, params, 'push');
}

/** The single "go back" action — used by the topbar back arrow and every
 * screen's explicit back button, so in-app back and the device/browser back
 * button behave identically and always land exactly where the user came
 * from. Falls back to the home screen if there's nothing left to pop (e.g.
 * the app was opened directly on an inner screen via a deep link). */
export function goBack(): void {
  if (navDepth > 0) { navDepth--; history.back(); }
  else navigate(HOME_VIEW);
}

function setupNav(): void {
  document.querySelectorAll<HTMLElement>('.tab').forEach((tab) => {
    tab.addEventListener('click', () => navigate(tab.dataset.view!));
  });

  document.getElementById('nav-action')!.addEventListener('click', () => {
    if (TAB_VIEWS.includes(currentView || '')) navigate('settings');
    else goBack();
  });

  document.getElementById('fab')!.addEventListener('click', () => navigate('form'));

  // light / dark: the sun or moon shows the mode the button switches to
  const themeBtn = document.getElementById('theme-toggle')!;
  const syncThemeBtn = (): void => {
    const dark = currentPalette().dark;
    themeBtn.innerHTML = icon(dark ? 'sun' : 'moon', 'icon-lg');
    themeBtn.title = dark ? 'מצב בהיר' : 'מצב כהה';
  };
  syncThemeBtn();
  themeBtn.addEventListener('click', () => { toggleLightDark(); syncThemeBtn(); });
  document.addEventListener('birds:theme-changed', syncThemeBtn);

  window.addEventListener('popstate', (e: PopStateEvent) => {
    const state = e.state as NavState | null;
    if (navDepth > 0) navDepth--;
    void showView(state?.view || HOME_VIEW, undefined, 'pop');
  });
}

/** Maps a status to what the topbar pill shows. The spinner only appears
 * while `syncing` (a local write is actively being pushed and we're online);
 * `idle` is a quiet, static "synced" icon — it does not auto-hide. Offline
 * with queued-but-unsent changes gets a small badge dot instead of a spin,
 * since nothing is actually being transmitted while offline. */
function syncPillContent(s: FirebaseSyncStatus): { icon: IconName | null; label: string; badge: boolean } {
  if (s.state === 'disabled') return { icon: null, label: '', badge: false };
  if (s.state === 'syncing') return { icon: 'refresh', label: 'מסנכרן...', badge: false };
  if (s.state === 'offline') {
    return s.pending
      ? { icon: 'wifiOff', label: 'שינויים ממתינים', badge: true }
      : { icon: 'wifiOff', label: 'לא מקוון', badge: false };
  }
  if (s.state === 'error') return { icon: 'alert', label: 'שגיאת סנכרון', badge: false };
  return { icon: 'check', label: 'מסונכרן', badge: false };
}

/** Live-updating date/time under the (fixed) app title in the top bar. */
function formatClock(d: Date): string {
  const weekday = d.toLocaleDateString('he-IL', { weekday: 'long' });
  const pad = (n: number): string => String(n).padStart(2, '0');
  const date = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${weekday}, ${date} | ${time}`;
}

function setupClock(): void {
  const el = document.getElementById('topbar-datetime');
  if (!el) return;
  const tick = (): void => { el.textContent = formatClock(new Date()); };
  tick();
  setInterval(tick, 1000);
}

/** Shows the real deployed build version — the same `version.json` Settings'
 * "נתונים מקומיים" screen already reads, stamped by the release workflow
 * (.github/workflows/build-release.yml) on every push with the next
 * `git tag`-derived version number. Not present in local dev (only written
 * into the production build), so this silently shows nothing there — same
 * as Settings' own fallback. */
async function setupVersionBadge(): Promise<void> {
  const el = document.getElementById('topbar-version');
  if (!el) return;
  // Prefer the version baked into this bundle: version.json comes from the
  // network, so right after a deploy it already names the *new* version
  // while this tab is still running the old cached code.
  if (__APP_VERSION__) { el.textContent = `גרסה ${__APP_VERSION__}`; return; }
  try {
    const { version } = await (await fetch('version.json')).json();
    if (version) el.textContent = `גרסה ${version}`;
  } catch { /* dev — no version.json */ }
}

/** The Android app's bundled version.json never changes — it asks GitHub
 * for the newest APK instead (fetchDeployedVersion); each release's APK sits
 * on its GitHub release. */
/** The release whose APK the banner offers (Android app only). */
let pendingApkVersion = '';

async function fetchDeployedVersion(): Promise<string> {
  // The Android app updates to the newest APK — ask GitHub for that directly;
  // the website can lag behind it (or run ahead of it) by a few minutes.
  if (isNativeApp()) return latestApkVersion();
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    return String((await res.json()).version || '');
  } catch {
    return '';
  }
}

/** true when version a (e.g. "2.0.266") is later than b. The website can
 * briefly serve an older version.json (a slower deploy finishing after a
 * newer one, or a cached copy) — that must never offer a "downgrade". */
function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

const LAST_SEEN_VERSION_KEY = 'lastSeenAppVersion';
const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

/** "עדכון זמין: מגרסה X לגרסה Y" — shown only in the small bottom banner
 * (the user asked for no separate popup dialog on top of it). */
async function showUpdateAvailable(knownNext?: string): Promise<void> {
  const next = knownNext ?? await fetchDeployedVersion();
  const current = __APP_VERSION__;
  const text = current && next && current !== next
    ? `עדכון זמין: מגרסה ${current} לגרסה ${next}`
    : next ? `עדכון זמין לגרסה ${next}` : 'גרסה חדשה זמינה';
  if (isNativeApp()) {
    if (!next || (current && !isNewerVersion(next, current))) return;
    // The website goes live a few minutes before that release's APK is
    // built — offer the update only once the APK is really there.
    if (!next || !(await AppUpdate.exists({ url: apkUrl(next) }).catch(() => ({ exists: false }))).exists) return;
    pendingApkVersion = next;
    // The app updates by installing the new APK over this one (data stays).
    const btn = document.getElementById('update-banner-btn');
    if (btn) btn.textContent = 'עדכון';
  }
  const banner = document.getElementById('update-banner');
  const label = document.getElementById('update-banner-text');
  if (label) label.textContent = text;
  if (banner) banner.hidden = false;
}

/** The Android app: a newer version was downloaded in the background. It's
 * switched to when the app goes to the background; the banner lets it happen now. */
function showOtaReady(version: string): void {
  const banner = document.getElementById('update-banner');
  const label = document.getElementById('update-banner-text');
  const btn = document.getElementById('update-banner-btn');
  if (label) label.textContent = `גרסה ${version} מוכנה ותופעל כשתצאו מהאפליקציה`;
  if (btn) btn.textContent = 'הפעלה עכשיו';
  if (banner) banner.hidden = false;
}

/** The Android app: the banner was up for a version that turned out not to
 * be newer (or was already installed) — take it down. */
function hideStaleUpdateBanner(): void {
  if (!isNativeApp()) return;
  const banner = document.getElementById('update-banner');
  if (banner) banner.hidden = true;
}

/** After an update lands: "האפליקציה עודכנה מגרסה X לגרסה Y", once. */
function showUpdatedNotice(): void {
  const current = __APP_VERSION__;
  if (!current) return; // dev build — no version
  let previous: string | null = null;
  try {
    previous = localStorage.getItem(LAST_SEEN_VERSION_KEY);
    localStorage.setItem(LAST_SEEN_VERSION_KEY, current);
  } catch { return; }
  if (previous === current) return;
  const news = unseenChangelog();
  const box = document.createElement('div');
  box.className = 'version-dialog';
  box.innerHTML = `
    <h3>${icon('check')} האפליקציה עודכנה</h3>
    <div class="version-dialog-versions">
      ${previous ? `<span><small>מגרסה</small><strong dir="ltr">${previous}</strong></span><span class="version-dialog-arrow">←</span>` : ''}
      <span><small>${previous ? 'לגרסה' : 'גרסה נוכחית'}</small><strong dir="ltr">${current}</strong></span>
    </div>
    ${news.length ? `<div class="whats-new-list whats-new-inline"><h4>מה חדש</h4>${changelogEntriesHtml(news)}</div>` : ''}
    <div class="modal-actions">
      <button type="button" class="btn btn-primary" id="vd-ok">אישור</button>
      <button type="button" class="btn" id="vd-all">כל העדכונים</button>
    </div>`;
  const close = showModal(box);
  markChangelogSeen();
  qs<HTMLButtonElement>(box, '#vd-ok').addEventListener('click', close);
  qs<HTMLButtonElement>(box, '#vd-all').addEventListener('click', () => { close(); openWhatsNew(); });
}

/** Short haptic pulse on interactive taps app-wide — delegated at the
 * document level (capture phase) so every button/checkbox/tag badge gets
 * feedback for free, current and future, instead of threading a call
 * through each view. Typing gets a lighter, throttled pulse so it doesn't
 * turn into a buzz on every keystroke. */
function setupHaptics(): void {
  document.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button, .btn, [role="button"], .tab, .tag-badge')) haptic();
  }, true);
  document.addEventListener('change', (e) => {
    const t = e.target as HTMLElement;
    if (t.matches('input[type="checkbox"], input[type="radio"], select')) haptic();
  }, true);
  let lastTypingHaptic = 0;
  document.addEventListener('input', (e) => {
    const t = e.target as HTMLElement;
    if (!t.matches('input[type="text"], input[type="number"], input[type="search"], input[type="url"], input[type="datetime-local"], textarea')) return;
    const now = Date.now();
    if (now - lastTypingHaptic < 150) return;
    lastTypingHaptic = now;
    haptic(4);
  }, true);
}

function setupStatusIndicator(): void {
  const dot = qs(document.body, '#net-status');
  const pill = qs(document.body, '#sync-pill');

  const paintNet = (): void => {
    dot.classList.toggle('offline', !navigator.onLine);
    dot.title = navigator.onLine ? 'מחובר לרשת' : 'ללא רשת — הכול נשמר מקומית';
  };
  window.addEventListener('online', paintNet);
  window.addEventListener('offline', paintNet);
  paintNet();

  onFirebaseSyncStatus((s) => {
    const { icon: iconName, label, badge } = syncPillContent(s);
    pill.innerHTML = iconName ? icon(iconName) + ` <span>${label}</span>` + (badge ? '<span class="sync-pill-dot"></span>' : '') : '';
    pill.title = s.message || label;
    pill.hidden = s.state === 'disabled';
    pill.className = 'sync-pill ' + s.state;
  });
}

async function init(): Promise<void> {
  if (isPatternLockEnabled()) {
    const overlay = document.createElement('div');
    overlay.className = 'pattern-lock-overlay';
    document.body.appendChild(overlay);
    await renderLockScreen(overlay);
    overlay.remove();
  }

  // The floating voice window (Android, over the home screen) draws only the
  // assistant — no tabs, views or update checks (lib/voice-float.ts).
  if (isNativeApp()) {
    const vf = await import('./lib/voice-float');
    if (await vf.isVoiceFloat()) {
      confirmOtaStarted();
      const { useMemoryFirestoreCache } = await import('./firebase/app');
      useMemoryFirestoreCache();
      await loadRegionSettings();
      void initFirebaseSyncFromSettings().catch((err: unknown) => console.warn('Firebase sync did not start', err));
      startWidgetSync(); // the home-screen widgets show what was just said
      await vf.bootVoiceFloat();
      return;
    }
  }

  hydrateIcons(document.body);
  await seedSpeciesIfEmpty(SPECIES_SEED, SPECIES_SEED_VERSION);
  await loadRegionSettings();
  await refreshTagsCache();
  await refreshSpeciesDetailsCache();

  for (const [name, view] of Object.entries(VIEWS)) {
    view.init(document.getElementById(`view-${name}`) as HTMLElement);
  }
  setupNav();
  setupStatusIndicator();
  setupClock();
  void setupVersionBadge();
  setupWhatsNewButton();
  setupHaptics();
  void startBackgroundSlideshow();
  setupBackupReminder();

  // register the Workbox service worker — with onNeedRefresh set, a new
  // deploy no longer reloads the page out from under the user the moment
  // it's detected; it just shows the bottom banner, and the actual reload
  // only happens once they tap "עדכון" themselves.
  // The Android app carries its files inside the APK — no service worker
  // there; it updates by downloading the newer APK (see the button below).
  let swRegistration: ServiceWorkerRegistration | undefined;
  const updateSW = isNativeApp() ? async (): Promise<void> => {} : registerSW({
    immediate: true,
    onNeedRefresh() { void showUpdateAvailable(); },
    onRegisteredSW(_url, reg) { swRegistration = reg; },
  });
  const applyUpdate = (): void => {
    // Remembered so the post-reload "עודכן מגרסה X לגרסה Y" popup can name it.
    try { localStorage.setItem(LAST_SEEN_VERSION_KEY, __APP_VERSION__); } catch { /* storage blocked */ }
    void updateSW(true);
    // The normal path reloads on the new SW's "controlling" event; if that
    // never arrives (no SW actually waiting, or the event is missed), reload
    // anyway rather than leaving the button stuck on "מעדכן..." forever.
    setTimeout(() => window.location.reload(), 4000);
  };
  const updateBtn = document.getElementById('update-banner-btn') as HTMLButtonElement | null;
  updateBtn?.addEventListener('click', () => {
    if (isNativeApp() && otaReady()) {
      // the new version is already downloaded — switch to it now
      try { localStorage.setItem(LAST_SEEN_VERSION_KEY, __APP_VERSION__); } catch { /* storage blocked */ }
      updateBtn.disabled = true;
      updateBtn.textContent = 'מעדכן...';
      void applyOta().catch(() => { updateBtn.disabled = false; updateBtn.textContent = 'הפעלה'; });
      return;
    }
    if (isNativeApp()) {
      // Android's download manager fetches the APK, then the phone's own
      // "update this app?" screen opens (data stays).
      const url = apkUrl(pendingApkVersion);
      updateBtn.disabled = true;
      updateBtn.textContent = 'מוריד...';
      void downloadAndInstall(pendingApkVersion, (pct) => { updateBtn.textContent = `מוריד... ${pct}%`; })
        .then(() => { updateBtn.textContent = 'התקנה'; })
        .catch((err: unknown) => {
          toast(`${(err as Error).message || 'ההורדה נכשלה'} — פותח את ההורדה בדפדפן`, true, 6000);
          window.location.href = url; // the phone's browser downloads it
          updateBtn.textContent = 'עדכון';
        })
        .finally(() => { updateBtn.disabled = false; });
      return;
    }
    updateBtn.disabled = true;
    updateBtn.textContent = 'מעדכן...';
    applyUpdate();
  });

  // An installed PWA left open can go days without the browser re-checking
  // for a new service worker on its own — check on every return to the app
  // and every few minutes, plus compare version.json directly as a fallback
  // in case the SW route never fires onNeedRefresh.
  const checkForUpdate = (): void => {
    if (isNativeApp()) {
      // The app updates itself in place (lib/ota.ts); only a release that
      // changes the native part asks for the full APK.
      void checkOta(__APP_VERSION__).then(async (r) => {
        if (r.kind === 'ready') { showOtaReady(r.version); return; }
        if (r.kind === 'needs-apk') { void showUpdateAvailable(r.version); return; }
        const next = await fetchDeployedVersion();
        if (__APP_VERSION__ && next && isNewerVersion(next, __APP_VERSION__)) void showUpdateAvailable(next);
        else hideStaleUpdateBanner();
      });
      return;
    }
    void swRegistration?.update().catch(() => { /* offline */ });
    void (async () => {
      const next = await fetchDeployedVersion();
      if (__APP_VERSION__ && next && isNewerVersion(next, __APP_VERSION__)) void showUpdateAvailable(next);
      else if (next && !isNewerVersion(next, __APP_VERSION__)) hideStaleUpdateBanner();
    })();
  };
  setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  setTimeout(checkForUpdate, 5000);
  showUpdatedNotice();
  if (isNativeApp()) {
    // this version started fine — keep it (a version that never gets here is rolled back)
    confirmOtaStarted();
    // a downloaded update is switched to when the app goes to the background
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden' || !otaReady()) return;
      try { localStorage.setItem(LAST_SEEN_VERSION_KEY, __APP_VERSION__); } catch { /* storage blocked */ }
      void applyOta().catch(() => undefined);
    });
  }

  // Cloud sync starts in the background: the app must open and work from what
  // is saved on the device even with no connection, or if starting the sync
  // fails for any reason — never wait on it before showing the first screen.
  void initFirebaseSyncFromSettings().catch((err: unknown) => console.warn('Firebase sync did not start', err));
  void listObservations().then((obs) => checkAndNotify(obs)).catch(() => { /* notifications are best-effort */ });

  // When a sync pulls remote changes (or any local write elsewhere fires
  // onDataChanged), refresh whatever screen is open — except the form: unlike
  // every other view, activate() there calls resetForm()/loadForEdit(), which
  // discards whatever the user is mid-composing. A stray mutation while the
  // form is open (e.g. quick-adding a tag from inside the form itself) must
  // not wipe out an in-progress observation just to refresh its suggestion lists.
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  onDataChanged(() => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { if (currentView && currentView !== 'form') void VIEWS[currentView]!.activate(); }, 150);
  });
  // Switching between the Israel and Tanzania species lists redraws the open
  // screen and the widgets (the form refreshes its own suggestion lists).
  window.addEventListener('birds:region-changed', () => {
    if (currentView && currentView !== 'form') void VIEWS[currentView]!.activate();
    refreshWidgets();
  });
  startRegionAutoSwitch();

  // An open observation closes by itself 3 hours after it was opened (lib/auto-close.ts).
  const autoClose = (): void => {
    void syncAutoClose((o) => toast(`התצפית${o.locationName ? ` ב${o.locationName}` : ''} נסגרה אוטומטית אחרי 3 שעות`, false, 6000)).catch(() => undefined);
  };
  let autoCloseTimer: ReturnType<typeof setTimeout> | undefined;
  onDataChanged(() => { clearTimeout(autoCloseTimer); autoCloseTimer = setTimeout(autoClose, 1000); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') autoClose(); });
  autoClose();

  // A hard refresh always lands on Home — in-session back/forward is the only
  // thing the hash fragment is meant to drive; per-view params (which
  // observation, which filter) live only in memory and can't survive a
  // reload anyway, so reopening whatever view the hash names would show a
  // stale/empty screen instead of a working one. The one exception: the
  // service worker's share-target redirect (see sw.ts + gallery.ts's
  // importSharedPhotos) — that hash means photos are waiting in the Cache
  // API to be picked up, so land on the Gallery tab instead once they are.
  if (location.hash === SHARE_TARGET_HASH) {
    history.replaceState(null, '', location.pathname + location.search);
    await galleryView.importSharedPhotos();
    await showView('gallery', undefined, 'replace');
  } else {
    await showView(HOME_VIEW, undefined, 'replace');
  }
  void setupAppLinks().catch((err: unknown) => console.warn('app links', err));
  void startWidgetSync();
  startNearbySync();
}

void init().catch((err: unknown) => {
  console.error(err);
  toast('שגיאה בטעינת האפליקציה: ' + (err as Error).message, true, 6000);
});
