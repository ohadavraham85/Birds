/* lib/ota.ts — the Android app updates itself in place, like the website:
 * each release also publishes app-web.zip (the app's web files) and
 * ota.json ({ version, nativeApi }). When a newer version is out and this
 * APK's native part is new enough for it, the zip is downloaded in the
 * background and switched to the next time the app goes to the background
 * (or right away from the banner) — no APK download, no install screen.
 * Only a release that changes the native part (a higher nativeApi) still
 * needs the full APK, through the update banner as before. */

import { AppUpdate } from './native';

const BASE = 'https://github.com/ohadavraham85/Birds/releases';

export type OtaResult =
  | { kind: 'none' }
  | { kind: 'ready'; version: string }
  | { kind: 'needs-apk'; version: string };

let readyPath = '';
let readyVersion = '';
let busy = false;

/** true when version a (e.g. "2.0.266") is newer than b. */
export function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** Checks for a newer release and, when it can be applied in place, downloads it. */
export async function checkOta(current: string): Promise<OtaResult> {
  if (busy) return readyVersion ? { kind: 'ready', version: readyVersion } : { kind: 'none' };
  busy = true;
  try {
    const res = await AppUpdate.fetchText({ url: `${BASE}/latest/download/ota.json` });
    if (res.status !== 200 || !res.text) return { kind: 'none' };
    const ota = JSON.parse(res.text) as { version?: string; nativeApi?: number };
    const version = String(ota.version || '');
    if (!version || !current || !isNewerVersion(version, current)) return { kind: 'none' };
    const info = await AppUpdate.info().catch(() => ({ nativeApi: 0, bundle: '', failed: '' }));
    if ((ota.nativeApi ?? 1) > info.nativeApi) return { kind: 'needs-apk', version };
    if (info.failed.endsWith(`/${version}`)) return { kind: 'needs-apk', version }; // that bundle didn't start here before
    if (readyVersion !== version) {
      const { path } = await AppUpdate.downloadBundle({ url: `${BASE}/download/v${version}/app-web.zip`, version });
      readyPath = path;
      readyVersion = version;
    }
    return { kind: 'ready', version };
  } catch {
    return { kind: 'none' }; // offline, or that release has no bundle — try again later
  } finally {
    busy = false;
  }
}

/** Switches to the downloaded version now (the app reloads into it). */
export async function applyOta(): Promise<boolean> {
  if (!readyPath) return false;
  await AppUpdate.applyBundle({ path: readyPath });
  return true;
}

export function otaReady(): string { return readyVersion; }

/** Called once the app has started — a bundle that never gets here is rolled back. */
export function confirmOtaStarted(): void {
  void AppUpdate.confirmBundle().catch(() => undefined);
}
