/* capacitor.config.ts — the Android app (APK) wrapping the same web app.
 * The web build in dist/ (base "/", no GitHub Pages prefix) is bundled into
 * the APK and runs from https://localhost inside the app, so it opens with
 * no connection at all; data syncs through the same Firebase household as the
 * website. Built by .github/workflows/android.yml. */
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.ohadavraham85.birds',
  appName: 'OBJ יומן צפרות',
  webDir: 'dist',
  android: {
    // The app's own pages only; no mixed http content.
    allowMixedContent: false,
  },
};

export default config;
