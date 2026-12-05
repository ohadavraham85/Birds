package io.github.ohadavraham85.birds.widgets;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import java.util.Locale;
import org.json.JSONObject;

/** "מפה" — all of Israel by default, with a pin for every place observed and
 * every saved place. A widget gets taps only (no pinch or drag), so: a tap
 * on a spot moves there and zooms in; "−" zooms out, "⌂" goes back to all of
 * Israel, "⤢" opens the app's full map at the same spot — all drawn by
 * MapRenderer with the app closed — and "+ מיקום" adds the current position. */
public class MapWidget extends BaseWidget {
    static final String ACTION_NAV = "io.github.ohadavraham85.birds.MAP_NAV";
    private static final String PREFS = "birds_map_widget";
    /** The invisible 3×3 tap areas over the map (row, column; left to right). */
    private static final int[][] CELLS = {
        { R.id.w_cell_00, R.id.w_cell_01, R.id.w_cell_02 },
        { R.id.w_cell_10, R.id.w_cell_11, R.id.w_cell_12 },
        { R.id.w_cell_20, R.id.w_cell_21, R.id.w_cell_22 },
    };

    @Override
    protected int layout() {
        return R.layout.widget_map;
    }

    /** What doesn't depend on which widget (several may be placed). */
    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        tint(v, R.id.w_add_bg, t.accent);
        v.setOnClickPendingIntent(R.id.w_add, link(c, "add-location"));
        JSONObject m = snap != null ? snap.optJSONObject("map") : null;
        String caption = m != null ? m.optString("caption") : "";
        v.setTextViewText(R.id.w_caption, caption.isEmpty() ? "מפה" : caption);
        colorText(v, t.soft, R.id.w_empty);
        v.setTextViewText(R.id.w_empty, snap == null ? OPEN_APP : "טוען את המפה... (צריך חיבור לאינטרנט בפעם הראשונה)");
    }

    /* ---------- per widget: where it looks ---------- */

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** The widget's size in dp: {width, height}. */
    private static int[] sizeDp(AppWidgetManager m, int id) {
        // in portrait: the narrowest width and the tallest height
        Bundle o = m.getAppWidgetOptions(id);
        int w = o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
        int h = o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
        return new int[] { w > 0 ? w : 250, h > 0 ? h : 300 };
    }

    /** {lat, lng, zoom}; all of Israel until moved. */
    private static double[] view(Context c, int id, int wDp, int hDp) {
        SharedPreferences p = prefs(c);
        if (p.contains("z_" + id)) {
            return new double[] { p.getFloat("lat_" + id, 31.4f), p.getFloat("lng_" + id, 35.05f), p.getInt("z_" + id, 7) };
        }
        double[] b = MapRenderer.ISRAEL;
        return new double[] { (b[0] + b[2]) / 2, (b[1] + b[3]) / 2, MapRenderer.fitZoom(b, wDp, hDp) };
    }

    private static void saveView(Context c, int id, double lat, double lng, int z) {
        prefs(c).edit().putFloat("lat_" + id, (float) lat).putFloat("lng_" + id, (float) lng).putInt("z_" + id, z).apply();
    }

    /** A button's tap: move, zoom, or back to all of Israel. */
    private static void navigate(Context c, int id, String op) {
        int[] size = sizeDp(AppWidgetManager.getInstance(c), id);
        if ("home".equals(op)) {
            prefs(c).edit().remove("lat_" + id).remove("lng_" + id).remove("z_" + id).apply();
            return;
        }
        double[] v = view(c, id, size[0], size[1]);
        int z = (int) v[2];
        double x = MapRenderer.worldX(v[1], z), y = MapRenderer.worldY(v[0], z);
        double stepX = size[0] * 0.4, stepY = size[1] * 0.4;
        if (op != null && op.startsWith("tap")) {
            // "tap<row><col>": move to that third of the map and zoom in
            int row = op.charAt(3) - '0', col = op.charAt(4) - '0';
            x += (col - 1) * size[0] / 3.0;
            y += (row - 1) * size[1] / 3.0;
            if (z < MapRenderer.MAX_ZOOM) { z++; x *= 2; y *= 2; }
            saveView(c, id, MapRenderer.latOf(y, z), MapRenderer.lngOf(x, z), z);
            return;
        }
        switch (op == null ? "" : op) {
            case "in": if (z < MapRenderer.MAX_ZOOM) { z++; x *= 2; y *= 2; } break;
            case "out": if (z > MapRenderer.MIN_ZOOM) { z--; x /= 2; y /= 2; } break;
            case "n": y -= stepY; break;
            case "s": y += stepY; break;
            case "e": x += stepX; break;
            case "w": x -= stepX; break;
            default: return;
        }
        saveView(c, id, MapRenderer.latOf(y, z), MapRenderer.lngOf(x, z), z);
    }

    private static PendingIntent nav(Context c, int id, String op) {
        Intent i = new Intent(c, MapWidget.class).setAction(ACTION_NAV)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id).putExtra("op", op);
        return PendingIntent.getBroadcast(c, (id + ":" + op).hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Draws one widget: quickly from cached tiles, then again once the
     * missing tiles have downloaded. Runs off the main thread. */
    private void draw(Context c, AppWidgetManager m, int id) {
        int[] size = sizeDp(m, id);
        double[] v = view(c, id, size[0], size[1]);
        int z = (int) v[2];
        // keep the picture small: it travels to the home screen in one message
        float density = c.getResources().getDisplayMetrics().density;
        float scale = Math.min(density, 2f);
        while (size[0] * scale * size[1] * scale > 280_000 && scale > 1f) scale -= 0.25f;
        int wPx = Math.round(size[0] * scale), hPx = Math.round(size[1] * scale);
        JSONObject snap = WidgetStore.snapshot(c);
        JSONObject map = snap != null ? snap.optJSONObject("map") : null;
        Theme t = new Theme(snap);
        for (int pass = 0; pass < 2; pass++) {
            Object[] r = MapRenderer.render(c, map, v[0], v[1], z, wPx, hPx, scale, t.accent, pass == 1);
            RemoteViews rv = render(c);
            rv.setImageViewBitmap(R.id.w_map, (Bitmap) r[0]);
            rv.setViewVisibility(R.id.w_map, View.VISIBLE);
            rv.setViewVisibility(R.id.w_empty, View.GONE);
            // the full map in the app (pinch-zoom works there), at the same spot
            rv.setOnClickPendingIntent(R.id.w_open, link(c, String.format(Locale.US, "map?lat=%.5f&lng=%.5f&z=%d", v[0], v[1], z)));
            rv.setOnClickPendingIntent(R.id.w_out, nav(c, id, "out"));
            rv.setOnClickPendingIntent(R.id.w_home, nav(c, id, "home"));
            for (int row = 0; row < 3; row++) for (int col = 0; col < 3; col++) {
                rv.setOnClickPendingIntent(CELLS[row][col], nav(c, id, "tap" + row + col));
            }
            m.updateAppWidget(id, rv);
            if ((Boolean) r[1]) break; // nothing missing — no second pass
        }
        MapRenderer.trimCache(c);
    }

    private void drawAll(Context c, int[] ids) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        for (int id : ids) {
            try {
                draw(c, m, id);
            } catch (Exception ignored) {
                // one bad draw shouldn't stop the rest
            }
        }
    }

    @Override
    public void onReceive(Context c, Intent intent) {
        String action = intent.getAction();
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        int[] ids;
        if (ACTION_NAV.equals(action)) {
            int id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1);
            if (id < 0) return;
            navigate(c, id, intent.getStringExtra("op"));
            ids = new int[] { id };
        } else if (AppWidgetManager.ACTION_APPWIDGET_UPDATE.equals(action) || AppWidgetManager.ACTION_APPWIDGET_OPTIONS_CHANGED.equals(action)) {
            ids = m.getAppWidgetIds(new ComponentName(c, MapWidget.class));
        } else {
            super.onReceive(c, intent); // deleted, enabled...
            return;
        }
        // tiles may need downloading — not on the main thread
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                drawAll(c, ids);
            } finally {
                pending.finish();
            }
        }).start();
    }

    @Override
    public void onDeleted(Context c, int[] ids) {
        SharedPreferences.Editor e = prefs(c).edit();
        for (int id : ids) e.remove("lat_" + id).remove("lng_" + id).remove("z_" + id);
        e.apply();
    }

    /** From the app (BaseWidget.refreshAll), already off the main thread. */
    @Override
    void updateAll(Context c) {
        drawAll(c, AppWidgetManager.getInstance(c).getAppWidgetIds(new ComponentName(c, MapWidget.class)));
    }
}
