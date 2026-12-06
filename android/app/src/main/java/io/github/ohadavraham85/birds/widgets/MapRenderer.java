package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Draws the map widget's picture: map tiles (satellite or street, as on the
 * app's map tab) and a pin for every place observed / saved. Done on the
 * phone itself — not by the app — so the widget's arrows and zoom buttons
 * work with the app closed. Tiles are kept in a small cache, so moving
 * around a familiar area needs no internet. */
final class MapRenderer {
    static final int TILE = 256;
    /** All of Israel — the default view. */
    static final double[] ISRAEL = { 29.45, 34.25, 33.33, 35.9 }; // south, west, north, east
    static final int MIN_ZOOM = 5;
    static final int MAX_ZOOM = 17;
    private static final String SATELLITE = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/%d/%d/%d"; // z/y/x
    private static final String STREET = "https://tile.openstreetmap.org/%d/%d/%d.png"; // z/x/y — Hebrew names in Israel
    private static final String HIKING = "https://israelhiking.osm.org.il/Hebrew/Tiles/%d/%d/%d.png"; // z/x/y, up to 16
    private static final int MAX_CACHED_TILES = 600;

    private MapRenderer() {}

    static double worldX(double lng, int z) {
        return (lng + 180) / 360 * TILE * Math.pow(2, z);
    }

    static double worldY(double lat, int z) {
        double s = Math.sin(Math.toRadians(lat));
        return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * Math.pow(2, z);
    }

    static double lngOf(double x, int z) {
        return x / (TILE * Math.pow(2, z)) * 360 - 180;
    }

    static double latOf(double y, int z) {
        double n = Math.PI - 2 * Math.PI * y / (TILE * Math.pow(2, z));
        return Math.toDegrees(Math.atan(Math.sinh(n)));
    }

    /** The closest zoom at which the box fits a view of w × h (map pixels). */
    static int fitZoom(double[] box, double w, double h) {
        for (int z = MAX_ZOOM; z > MIN_ZOOM; z--) {
            double dx = worldX(box[3], z) - worldX(box[1], z);
            double dy = worldY(box[0], z) - worldY(box[2], z);
            if (dx <= w * 0.95 && dy <= h * 0.95) return z;
        }
        return MIN_ZOOM;
    }

    private static File tileFile(Context c, String base, int z, int x, int y) {
        File dir = new File(c.getCacheDir(), "map-tiles");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        String key = "satellite".equals(base) ? "s" : "hiking".equals(base) ? "k" : "o";
        return new File(dir, key + "_" + z + "_" + x + "_" + y);
    }

    private static Bitmap tile(Context c, String base, int z, int x, int y, boolean network) {
        // the hiking map stops at zoom 16 — closer in, the Hebrew map
        if ("hiking".equals(base) && z > 16) base = "hebrew";
        boolean sat = "satellite".equals(base);
        int n = 1 << z;
        if (y < 0 || y >= n) return null;
        x = ((x % n) + n) % n;
        File f = tileFile(c, base, z, x, y);
        if (f.exists()) {
            Bitmap b = BitmapFactory.decodeFile(f.getAbsolutePath());
            if (b != null) return b;
        }
        if (!network) return null;
        try {
            String url = sat ? String.format(SATELLITE, z, y, x)
                : "hiking".equals(base) ? String.format(HIKING, z, x, y)
                : String.format(STREET, z, x, y);
            HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
            con.setConnectTimeout(4000);
            con.setReadTimeout(6000);
            // the OpenStreetMap tile servers ask apps to identify themselves
            con.setRequestProperty("User-Agent", "BirdsJournal-Android/2 (bird observation app)");
            if (con.getResponseCode() != 200) return null;
            File tmp = new File(f.getPath() + ".tmp");
            try (InputStream in = con.getInputStream(); FileOutputStream out = new FileOutputStream(tmp)) {
                byte[] buf = new byte[16384];
                int r;
                while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
            } finally {
                con.disconnect();
            }
            //noinspection ResultOfMethodCallIgnored
            tmp.renameTo(f);
            return BitmapFactory.decodeFile(f.getAbsolutePath());
        } catch (Exception e) {
            return null;
        }
    }

    /** Keeps the tile cache small. */
    static void trimCache(Context c) {
        File[] files = new File(c.getCacheDir(), "map-tiles").listFiles();
        if (files == null || files.length <= MAX_CACHED_TILES) return;
        Arrays.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        for (int i = 0; i < files.length - MAX_CACHED_TILES; i++) {
            //noinspection ResultOfMethodCallIgnored
            files[i].delete();
        }
    }

    /**
     * @param map     the snapshot's "map" part (pins, focus, satellite)
     * @param wPx     picture size in pixels; {@code scale} pixels per map pixel
     * @param network false = only tiles already cached (a quick first draw)
     * @return the picture, and whether every tile was there
     */
    static Object[] render(Context c, JSONObject map, double lat, double lng, int z, int wPx, int hPx, float scale, int accent, boolean network) {
        String base = map == null ? "hebrew" : map.optString("base", map.optBoolean("satellite", false) ? "satellite" : "hebrew");
        Object[] r0 = renderBase(c, map, base, lat, lng, z, wPx, hPx, scale, accent, network);
        // the hiking map's server may be down — the Hebrew map instead
        if ("hiking".equals(base) && !(Boolean) r0[2] && network) {
            return renderBase(c, map, "hebrew", lat, lng, z, wPx, hPx, scale, accent, true);
        }
        return r0;
    }

    private static Object[] renderBase(Context c, JSONObject map, String base, double lat, double lng, int z, int wPx, int hPx, float scale, int accent, boolean network) {
        boolean sat = "satellite".equals(base);
        double w = wPx / scale, h = hPx / scale;
        double ox = worldX(lng, z) - w / 2, oy = worldY(lat, z) - h / 2;
        Bitmap out = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.RGB_565);
        Canvas canvas = new Canvas(out);
        canvas.drawColor(sat ? Color.rgb(61, 74, 63) : Color.rgb(232, 228, 218));
        canvas.scale(scale, scale);

        int tx0 = (int) Math.floor(ox / TILE), tx1 = (int) Math.floor((ox + w - 1) / TILE);
        int ty0 = (int) Math.floor(oy / TILE), ty1 = (int) Math.floor((oy + h - 1) / TILE);
        List<int[]> wanted = new ArrayList<>();
        for (int ty = ty0; ty <= ty1; ty++) for (int tx = tx0; tx <= tx1; tx++) wanted.add(new int[] { tx, ty });
        Bitmap[] tiles = new Bitmap[wanted.size()];
        ExecutorService pool = Executors.newFixedThreadPool(4);
        for (int i = 0; i < wanted.size(); i++) {
            final int k = i;
            pool.execute(() -> tiles[k] = tile(c, base, z, wanted.get(k)[0], wanted.get(k)[1], network));
        }
        pool.shutdown();
        try {
            pool.awaitTermination(8, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        boolean complete = true;
        boolean any = false;
        Paint smooth = new Paint(Paint.FILTER_BITMAP_FLAG);
        for (int i = 0; i < wanted.size(); i++) {
            if (tiles[i] == null) { complete = false; continue; }
            any = true;
            canvas.drawBitmap(tiles[i], (float) (wanted.get(i)[0] * TILE - ox), (float) (wanted.get(i)[1] * TILE - oy), smooth);
        }

        // pins — bigger when zoomed in
        float r = z >= 12 ? 6f : z >= 9 ? 4.5f : 3.2f;
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
        ring.setStyle(Paint.Style.STROKE);
        JSONArray pins = map != null ? map.optJSONArray("pins") : null;
        for (int pass = 0; pass < 2 && pins != null; pass++) { // saved places under observed places
            for (int i = 0; i < pins.length(); i++) {
                JSONArray p = pins.optJSONArray(i);
                if (p == null || "tip".equals(p.optString(2))) continue;
                boolean place = "place".equals(p.optString(2));
                if (place != (pass == 0)) continue;
                float x = (float) (worldX(p.optDouble(1), z) - ox), y = (float) (worldY(p.optDouble(0), z) - oy);
                if (x < -10 || y < -10 || x > w + 10 || y > h + 10) continue;
                fill.setColor(place ? Color.WHITE : accent);
                ring.setColor(place ? Color.rgb(55, 71, 79) : Color.WHITE);
                ring.setStrokeWidth(place ? 1.6f : 1.8f);
                float rr = place ? r * 0.8f : r;
                canvas.drawCircle(x, y, rr, fill);
                canvas.drawCircle(x, y, rr, ring);
            }
        }
        // "נקודות ציון לציפור": amber, dashed, with a question mark
        Paint q = new Paint(Paint.ANTI_ALIAS_FLAG);
        q.setColor(Color.WHITE);
        q.setTextAlign(Paint.Align.CENTER);
        q.setFakeBoldText(true);
        Paint dash = new Paint(Paint.ANTI_ALIAS_FLAG);
        dash.setStyle(Paint.Style.STROKE);
        dash.setColor(Color.WHITE);
        dash.setStrokeWidth(1.6f);
        dash.setPathEffect(new android.graphics.DashPathEffect(new float[] { 2.5f, 2f }, 0));
        for (int i = 0; pins != null && i < pins.length(); i++) {
            JSONArray p = pins.optJSONArray(i);
            if (p == null || !"tip".equals(p.optString(2))) continue;
            float x = (float) (worldX(p.optDouble(1), z) - ox), y = (float) (worldY(p.optDouble(0), z) - oy);
            if (x < -10 || y < -10 || x > w + 10 || y > h + 10) continue;
            float rr = r * 1.35f;
            fill.setColor(Color.rgb(245, 158, 11));
            canvas.drawCircle(x, y, rr, fill);
            canvas.drawCircle(x, y, rr, dash);
            q.setTextSize(rr * 1.5f);
            canvas.drawText("?", x, y + rr * 0.52f, q);
        }

        JSONArray focus = map != null ? map.optJSONArray("focus") : null;
        if (focus != null) {
            float x = (float) (worldX(focus.optDouble(1), z) - ox), y = (float) (worldY(focus.optDouble(0), z) - oy);
            fill.setColor(Color.argb(70, 229, 57, 53));
            canvas.drawCircle(x, y, r * 2.4f, fill);
            fill.setColor(Color.rgb(229, 57, 53));
            canvas.drawCircle(x, y, r * 1.35f, fill);
            ring.setColor(Color.WHITE);
            ring.setStrokeWidth(2.2f);
            canvas.drawCircle(x, y, r * 1.35f, ring);
        }
        // the tile servers' required credit, small, in a corner
        Paint credit = new Paint(Paint.ANTI_ALIAS_FLAG);
        credit.setTextSize(7.5f);
        credit.setColor(Color.argb(200, 255, 255, 255));
        credit.setShadowLayer(1.5f, 0, 0, Color.BLACK);
        String who = sat ? "© Esri" : "hiking".equals(base) ? "© Israel Hiking Map, OSM" : "© OpenStreetMap";
        canvas.drawText(who, (float) (w - credit.measureText(who)) / 2, 10, credit);
        return new Object[] { out, complete, any };
    }
}
