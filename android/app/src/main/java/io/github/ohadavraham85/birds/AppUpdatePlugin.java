package io.github.ohadavraham85.birds;

import android.app.DownloadManager;
import android.content.Context;
import android.database.Cursor;
import android.os.Environment;
import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import android.app.Activity;
import android.content.SharedPreferences;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Updating the app from a newer birds.apk on GitHub (src/main.ts):
 * exists() tells whether that version's APK is out yet, install() downloads
 * it and opens Android's own "update this app?" screen. Android never lets
 * an app outside the Play Store replace itself without that one tap. */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    /** What the native side offers the web code. Raise it whenever native
     * code, the manifest, a plugin or a permission changes: a web bundle that
     * needs a higher number can't be updated in place (OTA) — the app asks
     * for the full APK instead. Must match REQUIRED_NATIVE_API in src/lib/native.ts. */
    static final int NATIVE_API = 7;

    /* ---------- in-place (OTA) updates of the web bundle ----------
     * Each release also carries app-web.zip (the app's web files) and
     * ota.json. The app downloads the zip into its own files, unpacks it, and
     * Capacitor serves it from there instead of the copy inside the APK
     * (Capacitor's own serverBasePath, kept across restarts; a newer APK
     * install drops it automatically). A bundle that doesn't confirm it
     * started (confirmBundle) within two launches is rolled back. */
    private static final String OTA_PREFS = "BirdsOta";

    private SharedPreferences capPrefs() {
        return getContext().getSharedPreferences(com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME, Activity.MODE_PRIVATE);
    }

    @Override
    public void load() {
        SharedPreferences ota = getContext().getSharedPreferences(OTA_PREFS, Activity.MODE_PRIVATE);
        int pending = ota.getInt("pendingBoots", 0);
        String path = capPrefs().getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, "");
        if (pending > 0 && path != null && !path.isEmpty()) {
            if (pending >= 2) {
                // the new bundle never confirmed it started — back to the APK's own files
                capPrefs().edit().putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, "").apply();
                ota.edit().putInt("pendingBoots", 0).putString("failed", path).apply();
                getBridge().getWebView().post(() -> getBridge().setServerAssetPath("public"));
            } else {
                ota.edit().putInt("pendingBoots", pending + 1).apply();
            }
        }
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("nativeApi", NATIVE_API);
        r.put("bundle", capPrefs().getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, ""));
        r.put("failed", getContext().getSharedPreferences(OTA_PREFS, Activity.MODE_PRIVATE).getString("failed", ""));
        call.resolve(r);
    }

    /** A small text file (ota.json) — fetched natively, since GitHub's downloads don't allow the app's origin. */
    @PluginMethod
    public void fetchText(PluginCall call) {
        String url = call.getString("url");
        if (url == null) { call.reject("no url"); return; }
        new Thread(() -> {
            try {
                HttpURLConnection c = open(url, "GET");
                int code = c.getResponseCode();
                JSObject r = new JSObject();
                r.put("status", code);
                if (code == 200) {
                    try (InputStream in = c.getInputStream()) {
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        byte[] buf = new byte[8192]; int n;
                        while ((n = in.read(buf)) > 0 && out.size() < 1_000_000) out.write(buf, 0, n);
                        r.put("text", out.toString("UTF-8"));
                    }
                }
                c.disconnect();
                call.resolve(r);
            } catch (Exception e) {
                call.reject("fetch failed: " + e.getMessage(), e);
            }
        }).start();
    }

    /** Downloads and unpacks a version's web bundle; resolves with its folder. */
    @PluginMethod
    public void downloadBundle(PluginCall call) {
        String url = call.getString("url");
        String version = call.getString("version", "");
        if (url == null || !version.matches("[0-9.]+")) { call.reject("bad request"); return; }
        new Thread(() -> {
            File root = new File(getContext().getFilesDir(), "bundles");
            File dir = new File(root, version);
            File tmp = new File(getContext().getCacheDir(), "bundle-" + version + ".zip");
            try {
                if (new File(dir, "index.html").isFile()) {
                    JSObject r = new JSObject(); r.put("path", dir.getAbsolutePath()); call.resolve(r); return;
                }
                HttpURLConnection c = open(url, "GET");
                if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
                try (InputStream in = new BufferedInputStream(c.getInputStream()); FileOutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536]; int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                c.disconnect();
                deleteTree(dir);
                File work = new File(root, version + ".part");
                deleteTree(work);
                work.mkdirs();
                String base = work.getCanonicalPath() + File.separator;
                try (ZipInputStream zin = new ZipInputStream(new BufferedInputStream(new java.io.FileInputStream(tmp)))) {
                    ZipEntry e; byte[] buf = new byte[65536];
                    while ((e = zin.getNextEntry()) != null) {
                        File f = new File(work, e.getName());
                        if (!f.getCanonicalPath().startsWith(base)) throw new Exception("bad entry " + e.getName());
                        if (e.isDirectory()) { f.mkdirs(); continue; }
                        f.getParentFile().mkdirs();
                        try (FileOutputStream out = new FileOutputStream(f)) { int n; while ((n = zin.read(buf)) > 0) out.write(buf, 0, n); }
                    }
                }
                if (!new File(work, "index.html").isFile()) throw new Exception("no index.html in the bundle");
                if (!work.renameTo(dir)) throw new Exception("could not place the bundle");
                JSObject r = new JSObject(); r.put("path", dir.getAbsolutePath()); call.resolve(r);
            } catch (Exception e) {
                call.reject("bundle download failed: " + e.getMessage(), e);
            } finally {
                tmp.delete();
            }
        }).start();
    }

    /** Switches the app to a downloaded bundle (reloads it) and keeps it across restarts. */
    @PluginMethod
    public void applyBundle(PluginCall call) {
        String path = call.getString("path");
        if (path == null || !new File(path, "index.html").isFile()) { call.reject("no such bundle"); return; }
        capPrefs().edit().putString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, path).apply();
        getContext().getSharedPreferences(OTA_PREFS, Activity.MODE_PRIVATE).edit().putInt("pendingBoots", 1).apply();
        // only the new bundle is kept
        File[] others = new File(getContext().getFilesDir(), "bundles").listFiles();
        if (others != null) for (File f : others) if (!f.getAbsolutePath().equals(new File(path).getAbsolutePath())) deleteTree(f);
        call.resolve();
        getBridge().getWebView().post(() -> getBridge().setServerBasePath(path));
    }

    /** The running bundle started fine — keep it. */
    @PluginMethod
    public void confirmBundle(PluginCall call) {
        getContext().getSharedPreferences(OTA_PREFS, Activity.MODE_PRIVATE).edit().putInt("pendingBoots", 0).apply();
        call.resolve();
    }

    private static void deleteTree(File f) {
        if (f == null || !f.exists()) return;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    private static HttpURLConnection open(String url, String method) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(60000);
        return c;
    }

    @PluginMethod
    public void exists(PluginCall call) {
        String url = call.getString("url");
        if (url == null) { call.reject("missing url"); return; }
        try {
            HttpURLConnection c = open(url, "HEAD");
            int code = c.getResponseCode();
            c.disconnect();
            call.resolve(new JSObject().put("exists", code == 200));
        } catch (Exception e) {
            call.resolve(new JSObject().put("exists", false));
        }
    }

    /** The version of the newest published APK: GitHub answers
     * releases/latest/download/birds.apk with a redirect to
     * releases/download/v<version>/birds.apk — read it from there. */
    @PluginMethod
    public void latest(PluginCall call) {
        String url = call.getString("url");
        if (url == null) { call.reject("missing url"); return; }
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod("HEAD");
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(15000);
            int code = c.getResponseCode();
            String location = c.getHeaderField("Location");
            c.disconnect();
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("/download/v([0-9.]+)/").matcher(location == null ? "" : location);
            call.resolve(new JSObject().put("version", code >= 300 && code < 400 && m.find() ? m.group(1) : ""));
        } catch (Exception e) {
            call.resolve(new JSObject().put("version", ""));
        }
    }

    /** Where a short link leads (maps.app.goo.gl/…, goo.gl/maps/…) — the
     * coordinates are in the full address. Used for shared locations. */
    @PluginMethod
    public void resolveUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null) { call.reject("missing url"); return; }
        try {
            String current = url;
            for (int i = 0; i < 6; i++) {
                HttpURLConnection c = (HttpURLConnection) new URL(current).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setRequestMethod("GET");
                c.setConnectTimeout(10000);
                c.setReadTimeout(10000);
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Android) BirdsJournal");
                int code = c.getResponseCode();
                String next = c.getHeaderField("Location");
                c.disconnect();
                if (code < 300 || code >= 400 || next == null) break;
                current = new URL(new URL(current), next).toString();
            }
            call.resolve(new JSObject().put("url", current));
        } catch (Exception e) {
            call.resolve(new JSObject().put("url", url));
        }
    }

    /** Starts downloading the APK with Android's own download manager
     * (handles redirects, slow or dropped connections, and shows its own
     * progress notification). Returns its id for progress() / openInstaller(). */
    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url");
        if (url == null) { call.reject("missing url"); return; }
        try {
            Context c = getContext();
            File dir = c.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir != null) {
                File[] old = dir.listFiles((d, name) -> name.endsWith(".apk"));
                if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
                    f.delete();
            }
            String version = call.getString("version", "");
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url))
                .setTitle("יומן צפרות — עדכון" + (version.isEmpty() ? "" : " " + version))
                .setDescription("לחיצה בסיום מתקינה את הגרסה החדשה")
                .setMimeType("application/vnd.android.package-archive")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalFilesDir(c, Environment.DIRECTORY_DOWNLOADS, "birds-" + (version.isEmpty() ? "update" : version) + ".apk");
            DownloadManager dm = (DownloadManager) c.getSystemService(Context.DOWNLOAD_SERVICE);
            long id = dm.enqueue(req);
            call.resolve(new JSObject().put("id", id));
        } catch (Exception e) {
            call.reject("download failed: " + e.getMessage(), e);
        }
    }

    /** {status: pending|running|paused|done|failed, percent, reason} */
    @PluginMethod
    public void progress(PluginCall call) {
        long id = call.getLong("id", -1L);
        DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
        JSObject o = new JSObject();
        try (Cursor cur = dm.query(new DownloadManager.Query().setFilterById(id))) {
            if (cur == null || !cur.moveToFirst()) {
                o.put("status", "failed").put("percent", 0).put("reason", "not found");
            } else {
                int st = cur.getInt(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                long done = cur.getLong(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                long total = cur.getLong(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                int reason = cur.getInt(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                String status = st == DownloadManager.STATUS_SUCCESSFUL ? "done"
                    : st == DownloadManager.STATUS_FAILED ? "failed"
                    : st == DownloadManager.STATUS_PAUSED ? "paused"
                    : st == DownloadManager.STATUS_PENDING ? "pending" : "running";
                o.put("status", status).put("percent", total > 0 ? (int) (done * 100 / total) : 0).put("reason", String.valueOf(reason));
            }
        } catch (Exception e) {
            o.put("status", "failed").put("percent", 0).put("reason", e.getMessage());
        }
        call.resolve(o);
    }

    /** Opens Android's "update this app?" screen for a finished download. */
    @PluginMethod
    public void openInstaller(PluginCall call) {
        long id = call.getLong("id", -1L);
        Context c = getContext();
        try {
            DownloadManager dm = (DownloadManager) c.getSystemService(Context.DOWNLOAD_SERVICE);
            Uri uri = null;
            try (Cursor cur = dm.query(new DownloadManager.Query().setFilterById(id))) {
                if (cur != null && cur.moveToFirst()) {
                    String local = cur.getString(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_LOCAL_URI));
                    if (local != null) uri = FileProvider.getUriForFile(c, c.getPackageName() + ".fileprovider", new File(Uri.parse(local).getPath()));
                }
            }
            if (uri == null) uri = dm.getUriForDownloadedFile(id);
            if (uri == null) { call.reject("file not found"); return; }
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("installer failed: " + e.getMessage(), e);
        }
    }
}
