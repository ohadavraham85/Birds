package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.graphics.Bitmap;
import android.view.View;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "מפה" — a picture of the map around the open (or latest) observation,
 * drawn by the app (src/lib/widget-map.ts); a tap opens the map tab, and
 * "+ מיקום" saves where you are now as a place or starts an observation there. */
public class MapWidget extends BaseWidget {
    @Override
    protected int layout() {
        return R.layout.widget_map;
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        tint(v, R.id.w_add_bg, t.accent);
        v.setOnClickPendingIntent(R.id.w_add, link(c, "add-location"));
        v.setOnClickPendingIntent(R.id.w_main, link(c, "map"));
        Bitmap map = WidgetStore.mapImage(c);
        JSONObject m = snap != null ? snap.optJSONObject("map") : null;
        String caption = m != null ? m.optString("caption") : "";
        if (map != null) {
            v.setImageViewBitmap(R.id.w_map, map);
            v.setViewVisibility(R.id.w_map, View.VISIBLE);
            v.setViewVisibility(R.id.w_empty, View.GONE);
        } else {
            v.setViewVisibility(R.id.w_map, View.GONE);
            v.setViewVisibility(R.id.w_empty, View.VISIBLE);
            colorText(v, t.soft, R.id.w_empty);
            v.setTextViewText(R.id.w_empty, snap == null ? OPEN_APP : "המפה תופיע אחרי תצפית עם מיקום (צריך חיבור לאינטרנט כדי לצייר אותה)");
        }
        v.setTextViewText(R.id.w_caption, caption.isEmpty() ? "מפה" : caption);
    }
}
