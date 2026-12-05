package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import org.json.JSONObject;

/** Where the widgets' data lives between app runs: the snapshot JSON in
 * SharedPreferences and the bird picture as a file. */
final class WidgetStore {
    private static final String PREFS = "birds_widgets";
    private static final String KEY = "snapshot";
    private static final String IMAGE = "widget_bird.jpg";

    private WidgetStore() {}

    private static final String MAP_IMAGE = "widget_map.jpg";

    static void save(Context c, String snapshot, String birdImageB64, String mapImageB64) throws IOException {
        c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, snapshot).apply();
        saveImage(c, IMAGE, birdImageB64);
        saveImage(c, MAP_IMAGE, mapImageB64);
    }

    /** null = unchanged, "" = remove. */
    private static void saveImage(Context c, String name, String b64) throws IOException {
        if (b64 == null) return;
        File file = new File(c.getFilesDir(), name);
        if (b64.isEmpty()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            return;
        }
        byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
        File tmp = new File(c.getFilesDir(), name + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(bytes);
        }
        if (!tmp.renameTo(file)) throw new IOException("rename failed");
    }

    /** The map picture, in a compact pixel format (a widget's pictures
     * travel to the home screen in one limited-size message). */
    static Bitmap mapImage(Context c) {
        File file = new File(c.getFilesDir(), MAP_IMAGE);
        if (!file.exists()) return null;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inPreferredConfig = Bitmap.Config.RGB_565;
        return BitmapFactory.decodeFile(file.getAbsolutePath(), o);
    }

    /** null until the app has run once. */
    static JSONObject snapshot(Context c) {
        String raw = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null);
        if (raw == null) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    /** The bird picture with rounded corners, or null. */
    static Bitmap birdImage(Context c) {
        File file = new File(c.getFilesDir(), IMAGE);
        if (!file.exists()) return null;
        Bitmap src = BitmapFactory.decodeFile(file.getAbsolutePath());
        if (src == null) return null;
        int size = Math.min(256, Math.min(src.getWidth(), src.getHeight()));
        Bitmap scaled = Bitmap.createScaledBitmap(src, size, size, true);
        Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setShader(new BitmapShader(scaled, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
        float r = size * 0.16f;
        new Canvas(out).drawRoundRect(new RectF(0, 0, size, size), r, r, paint);
        return out;
    }
}
