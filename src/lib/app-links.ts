/* lib/app-links.ts — birds://… links that open a screen of the Android app.
 * The home-screen widgets' buttons and taps use them (see
 * android/app/src/main/java/…/widgets and the intent filter in
 * AndroidManifest.xml). Nothing here runs in a browser. */

import { App } from '@capacitor/app';
import { isNativeApp } from './native';
import { navigate } from '../main';
import { openVoiceAssistant } from './voice-assistant-modal';
import { getFirebaseSyncCode } from '../firebase/firestore-sync';
import { showModal } from './ui';
import { icon } from './icons';

function open(raw: string): void {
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
    case 'species': navigate('species', name ? { species: name } : undefined); break;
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
  await App.addListener('appUrlOpen', ({ url }) => open(url));
  // The app was started by one (a widget tapped while it was closed).
  const launch = await App.getLaunchUrl();
  if (launch?.url) open(launch.url);
}
