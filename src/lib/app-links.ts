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
import { openAddLocation } from './add-location';
import { handleSharedLocation } from './shared-location';
import { quickVoice } from './quick-voice';
import { closeActiveObservation, getActiveObservation } from './voice-assistant';
import { extendAutoClose, hhmm } from './auto-close';
import { saveFromNotification } from '../views/form';
import { onObservationOpened, refreshActiveObservation, startObservationTracking } from './active-tracking';
import { initNativeNotifications, checkAndNotify } from './notifications';
import { onDataChanged, listObservations } from '../db/repository';

export function openAppLink(raw: string): void {
  // a geo: link opened with the app — a location to add
  if (/^geo:/i.test(raw)) { void handleSharedLocation(raw); return; }
  let url: URL;
  try { url = new URL(raw); } catch { return; }
  if (url.protocol !== 'birds:') return;
  // birds://new → host "new"; birds:///new → pathname "/new"
  const target = (url.host || url.pathname.replace(/^\/+/, '')).toLowerCase();
  const id = url.searchParams.get('id') || '';
  const name = url.searchParams.get('name') || '';
  switch (target) {
    case 'new': navigate('form'); break;
    // the form's recording notification: "סגירת התצפית" saves it
    case 'save-form': saveFromNotification(); break;
    // the notification of an unsaved observation: back into the form
    case 'draft': navigate('form', id ? { resumeDraft: true, resumeDraftId: id } : undefined); break;
    case 'assistant': navigate('home'); openVoiceAssistant({ listen: url.searchParams.has('listen') }); break;
    case 'observation': if (id) navigate('detail', { viewId: id }); else navigate('cards'); break;
    case 'species': navigate('species', name ? { species: name } : url.searchParams.has('search') ? { focusSearch: true } : undefined); break;
    case 'journal': navigate('cards'); break;
    // the voice widget / the notification's "הוספה בקול": straight to speaking
    case 'voice': navigate('home'); void quickVoice(); break;
    // text shared to the app — a location (MainActivity.fromShare)
    case 'shared': void handleSharedLocation(url.searchParams.get('text') || '', url.searchParams.get('from') || ''); break;
    // "תצפית חדשה כאן" in the "you're near a birding site" notification
    case 'new-at': {
      const lat = Number(url.searchParams.get('lat'));
      const lng = Number(url.searchParams.get('lng'));
      navigate('form', lat && lng ? { lat, lng, ...(name ? { locationName: name } : {}) } : undefined);
      break;
    }
    case 'map': {
      const lat = Number(url.searchParams.get('lat'));
      const lng = Number(url.searchParams.get('lng'));
      const z = Number(url.searchParams.get('z'));
      navigate('map', lat && lng && z ? { lat, lng, mapZoom: z } : undefined);
      break;
    }
    // the map widget's "+ מיקום"
    case 'add-location': navigate('map'); openAddLocation(); break;
    // buttons of the open observation's notification (lib/active-tracking.ts)
    case 'track':
      void getActiveObservation().then(async (o) => {
        if (!o || (id && o.id !== id)) return;
        toast(await startObservationTracking(o) ? 'המסלול מוקלט' : 'אין הרשאת מיקום — אפשר לאשר אותה בהגדרות הטלפון', false, 5000);
        await refreshActiveObservation();
      });
      break;
    case 'close':
      void getActiveObservation().then(async (o) => {
        if (!o || (id && o.id !== id)) { toast('התצפית כבר סגורה'); return; }
        const r = await closeActiveObservation();
        toast(r.reply.split('\n')[0]!, false, 5000);
        navigate('detail', { viewId: o.id });
      });
      break;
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
  // The open-observation notification first, so nothing below can keep it from running.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = (): void => { clearTimeout(timer); timer = setTimeout(() => { void refreshActiveObservation().catch(() => undefined); }, 800); };
  onDataChanged(refresh);
  window.addEventListener('birds:drafts-changed', refresh);
  // on leaving the app too (an unsaved observation left in the form), at once
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
    else void refreshActiveObservation().catch(() => undefined);
  });
  refresh();
  window.addEventListener('birds:observation-opened', (e) => { void onObservationOpened(String((e as CustomEvent).detail)); });
  // reminders: a tap opens what they're about
  try {
    await LocalNotifications.addListener('localNotificationActionPerformed', ({ notification, actionId }) => {
      const extra = (notification.extra ?? {}) as { url?: string; obsId?: string };
      // the auto-close warning's buttons (lib/auto-close.ts)
      if (actionId === 'keep') {
        void extendAutoClose(extra.obsId).then((at) => { if (at) toast(`התצפית נשארת פתוחה עד ${hhmm(at)}`, false, 5000); });
        return;
      }
      if (actionId === 'close') { openAppLink(`birds://close?id=${encodeURIComponent(extra.obsId || '')}`); return; }
      if (extra.url) openAppLink(extra.url);
    });
  } catch { /* the plugin isn't there — the open-observation notification still works */ }
  await initNativeNotifications().catch(() => undefined);
  // Reminders are scheduled ahead with the phone; redo it on start and when
  // leaving the app (new observations change "on this day" / the long break).
  const reschedule = (): void => { void listObservations().then(checkAndNotify).catch(() => undefined); };
  reschedule();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') reschedule(); });
}
