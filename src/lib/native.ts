/* lib/native.ts — the few places where the Android app (APK, see
 * capacitor.config.ts) has to do things differently from the website.
 * Everything else is the same code on both. */

import { Capacitor, registerPlugin } from '@capacitor/core';

/** True inside the Android app, false in a browser (computer or phone). */
export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

/** The app's own updater (android/…/AppUpdatePlugin.java). */
export const AppUpdate = registerPlugin<{
  exists(options: { url: string }): Promise<{ exists: boolean }>;
  /** Android's download manager — see downloadAndInstall(). */
  download(options: { url: string; version: string }): Promise<{ id: number }>;
  progress(options: { id: number }): Promise<{ status: 'pending' | 'running' | 'paused' | 'done' | 'failed'; percent: number; reason: string }>;
  openInstaller(options: { id: number }): Promise<void>;
  latest(options: { url: string }): Promise<{ version: string }>;
  resolveUrl(options: { url: string }): Promise<{ url: string }>;
  /** In-place (OTA) updates of the web files — see lib/ota.ts. */
  info(): Promise<{ nativeApi: number; bundle: string; failed: string }>;
  fetchText(options: { url: string }): Promise<{ status: number; text?: string }>;
  downloadBundle(options: { url: string; version: string }): Promise<{ path: string }>;
  applyBundle(options: { path: string }): Promise<void>;
  confirmBundle(): Promise<void>;
}>('AppUpdate');

/** The native API level this web code needs (AppUpdatePlugin.NATIVE_API).
 * Raise both together whenever native code, the manifest, a plugin or a
 * permission changes — CI publishes it in ota.json, and an app with a lower
 * level is asked for the full APK instead of updating in place. */
export const REQUIRED_NATIVE_API = 2;

/** The newest published APK's version ('' when unknown / offline). */
export async function latestApkVersion(): Promise<string> {
  const r = await AppUpdate.latest({ url: 'https://github.com/ohadavraham85/Birds/releases/latest/download/birds.apk' }).catch(() => ({ version: '' }));
  return r.version;
}

/** Where CI puts the APK of a given release. */
export const apkUrl = (version: string): string =>
  `https://github.com/ohadavraham85/Birds/releases/download/v${version}/birds.apk`;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Hands a file to the user: a normal download in a browser; in the app
 * (where a download link does nothing) the file is written to the app's cache
 * and the phone's share sheet opens, to save it to Files / Drive or send it. */
export async function shareOrDownload(blob: Blob, fileName: string): Promise<void> {
  if (!isNativeApp()) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    return;
  }
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
  const safeName = fileName.replace(/[\\/:*?"<>|]/g, '_');
  const { uri } = await Filesystem.writeFile({ path: safeName, data: await blobToBase64(blob), directory: Directory.Cache });
  try {
    await Share.share({ title: fileName, files: [uri] });
  } catch (err) {
    // Closing the share sheet without choosing counts as an error — not one.
    if (!/cancel/i.test(String((err as Error)?.message ?? err))) throw err;
  }
}

/** Downloads the version's APK with Android's own download manager (progress
 * in the top bar too) and opens the "update this app?" screen when done.
 * `onProgress` gets the percent; rejects if the download fails. */
export async function downloadAndInstall(version: string, onProgress: (percent: number) => void): Promise<void> {
  const { id } = await AppUpdate.download({ url: apkUrl(version), version });
  let stalled = 0;
  let last = -1;
  for (;;) {
    await new Promise((r) => setTimeout(r, 700));
    const p = await AppUpdate.progress({ id });
    if (p.status === 'done') { onProgress(100); await AppUpdate.openInstaller({ id }); return; }
    if (p.status === 'failed') throw new Error(`ההורדה נכשלה (${p.reason})`);
    onProgress(p.percent);
    // no progress at all for 2 minutes — give up (the browser is the fallback)
    stalled = p.percent === last ? stalled + 1 : 0;
    last = p.percent;
    if (stalled > 170) throw new Error('ההורדה לא מתקדמת');
  }
}
