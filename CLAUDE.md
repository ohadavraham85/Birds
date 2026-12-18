# Birds — notes for Claude

- **Every user-visible change adds a "מה חדש" entry** at the top of
  `src/data/changelog.ts` (next `id`, today's date, a short Hebrew title and
  1–3 Hebrew bullet points written for the user, not for developers). Leave
  `version` out — CI assigns the release number at merge time.
- Run `npm run build` (includes `tsc`) before pushing.
- Releases deploy automatically from the default branch
  (`claude/bird-observation-pwa-kqedtw`); the user wants changes merged
  there without asking.
- The Android app updates its web files in place (src/lib/ota.ts, app-web.zip +
  ota.json on each release). **Any change to native code, AndroidManifest, a
  Capacitor plugin or a permission must raise both `NATIVE_API` in
  `AppUpdatePlugin.java` and `REQUIRED_NATIVE_API` in `src/lib/native.ts`**, so
  older APKs are asked for the full APK instead of loading web code they can't run.
