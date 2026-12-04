/* lib/app-links.ts — birds://… links that open a screen of the Android app.
 * The home-screen widgets' buttons and taps use them (see
 * android/app/src/main/java/…/widgets and the intent filter in
 * AndroidManifest.xml). Nothing here runs in a browser. */

import { App } from '@capacitor/app';
import { isNativeApp } from './native';
import { navigate } from '../main';
import { openVoiceAssistant } from './voice-assistant-modal';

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

/** Call once the app's screens are ready. */
export async function setupAppLinks(): Promise<void> {
  if (!isNativeApp()) return;
  await App.addListener('appUrlOpen', ({ url }) => open(url));
  // The app was started by one (a widget tapped while it was closed).
  const launch = await App.getLaunchUrl();
  if (launch?.url) open(launch.url);
}
