package io.github.ohadavraham85.birds;

import android.content.Intent;
import android.net.Uri;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Updating the app from a newer birds.apk on GitHub (src/main.ts):
 * exists() tells whether that version's APK is out yet, install() downloads
 * it and opens Android's own "update this app?" screen. Android never lets
 * an app outside the Play Store replace itself without that one tap. */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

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

    @PluginMethod
    public void install(PluginCall call) {
        String url = call.getString("url");
        if (url == null) { call.reject("missing url"); return; }
        try {
            File dir = new File(getContext().getCacheDir(), "updates");
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            File apk = new File(dir, "birds.apk");
            HttpURLConnection c = open(url, "GET");
            if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
            try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(apk)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            } finally {
                c.disconnect();
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("update download failed: " + e.getMessage(), e);
        }
    }
}
