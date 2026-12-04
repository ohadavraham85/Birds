/* lib/app-links.ts — birds://… links that open a screen of the Android app.
 * The home-screen widgets' buttons and taps use them (see
 * android/app/src/main/java/…/widgets and the intent filter in
 * AndroidManifest.xml). Nothing here runs in a browser. */

import { App } from '@capacitor/app';
import { LocalNotifications } from '@capacitor/local-notifications';
import { isNativeApp } from './native';
import { navigate } from '../main';
import { openVoiceAssistant } from './voice-assistant-modal';
import { getFirebaseSyncCode } from '../firebase/firestore-sync';
import { showModal } from './ui';
import { icon } from './icons';
import { toast } from './ui';
import { closeActiveObservation, getActiveObservation } from './voice-assistant';
import { onObservationOpened, refreshActiveObservation, startObservationTracking } from './active-tracking';
import { initNativeNotifications, checkAndNotify } from './notifications';
import { onDataChanged, listObservations } from '../db/repository';

export function openAppLink(raw: string): void {
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== 'birds:') return;
  // birds://new → host "new"; birds:///new → pathname "/new"
  const target = (url.host || url.pathname.replace(/^\/+/, '')).toLowerCase();
  const id = url.searchParams.get('id') || '';
  const name = url.searchParams.get('name') || '';
  switch (target) {
    case 'new': navigate('form'); break;
    case 'assistant': navigate('home'); openVoiceAssistant(); break;
    case 'observation': if (id) navigate('detail', { viewId: id }); else navigate('cards'); break;
    case 'species': navigate('species', name ? { species: name } : url.searchParams.has('search') ? { focusSearch: true } : undefined); break;
    case 'journal': navigate('cards'); break;
    default: navigate('home');
  }
}

/** The Android app keeps its own copy of the data, separate from the
 * browser's — it fills from the cloud only once it has the same "קוד משפחה"
 * as the other devices. Until then, say so on every start. */
async function askForFamilyCode(): Promise<void> {
  if (await getFirebaseSyncCode()) return;
  const box = document.createElement('div');
  box.innerHTML = `
    <h3>${icon('cloud')} חיבור לנתונים שלך</h3>
    <p>האפליקציה עוד לא מחוברת לסנכרון, ולכן היא ריקה. כדי לקבל את כל התצפיות, המינים והתמונות מהאתר, מזינים כאן את אותו <strong>קוד משפחה</strong> שמוגדר במחשב (שם: הגדרות ← סנכרון וגיבוי).</p>
    <div class="modal-actions">
      <button type="button" class="btn btn-primary" id="fc-go">${icon('gear')} להזנת הקוד</button>
      <button type="button" class="btn" id="fc-later">אחר כך</button>
    </div>`;
  const close = showModal(box);
  box.querySelector('#fc-go')!.addEventListener('click', () => { close(); navigate('settings', { settingsCategory: 'sync' }); });
  box.querySelector('#fc-later')!.addEventListener('click', close);
}

/** Call once the app's screens are ready. */
export async function setupAppLinks(): Promise<void> {
  if (!isNativeApp()) return;
  void askForFamilyCode().catch(() => undefined);
  await App.addListener('appUrlOpen', ({ url }) => openAppLink(url));
  // The app was started by one (a widget tapped while it was closed).
  const launch = await App.getLaunchUrl();
  if (launch?.url) openAppLink(launch.url);
  await setupNotifications();
}

/** Notifications in the top bar: taps and buttons, the open observation's
 * notification and route (lib/active-tracking.ts), and the reminders. */
async function setupNotifications(): Promise<void> {
  await LocalNotifications.registerActionTypes({ types: [{ id: 'active-obs', actions: [
    { id: 'assistant', title: 'הוספה בקול' },
    { id: 'track', title: 'הקלטת מסלול' },
    { id: 'close', title: 'סגירת התצפית' },
  ] }] });
  await LocalNotifications.addListener('localNotificationActionPerformed', ({ actionId, notification }) => {
    const url = String((notification.extra as { url?: string } | undefined)?.url || '');
    if (actionId === 'assistant') { openAppLink('birds://assistant'); return; }
    if (actionId === 'close') {
      void closeActiveObservation().then((r) => toast(r.reply.split('\n')[0]!, false, 5000));
      return;
    }
    if (actionId === 'track') {
      void getActiveObservation().then(async (o) => {
        if (!o) return;
        toast(await startObservationTracking(o) ? 'המסלול מוקלט' : 'אין הרשאת מיקום — אפשר לאשר אותה בהגדרות הטלפון', false, 5000);
        await refreshActiveObservation();
      });
      return;
    }
    if (url) openAppLink(url);
  });
  window.addEventListener('birds:observation-opened', (e) => { void onObservationOpened(String((e as CustomEvent).detail)); });
  await initNativeNotifications().catch(() => undefined);
  // Reminders are scheduled ahead with the phone; redo it on start and when
  // leaving the app (new observations change "on this day" / the long break).
  const reschedule = (): void => { void listObservations().then(checkAndNotify).catch(() => undefined); };
  reschedule();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') reschedule(); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = (): void => { clearTimeout(timer); timer = setTimeout(() => { void refreshActiveObservation().catch(() => undefined); }, 800); };
  onDataChanged(refresh);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  refresh();
}
