package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONArray;
import org.json.JSONObject;

/** "דשבורד" — this year's and this month's numbers at a glance. (The class
 * keeps its old name so a widget already on the home screen turns into this one.) */
public class SpeciesWidget extends BaseWidget {
    private static final int[][] TILES = {
        { R.id.w_t1_bg, R.id.w_t1_val, R.id.w_t1_lab },
        { R.id.w_t2_bg, R.id.w_t2_val, R.id.w_t2_lab },
        { R.id.w_t3_bg, R.id.w_t3_val, R.id.w_t3_lab },
        { R.id.w_t4_bg, R.id.w_t4_val, R.id.w_t4_lab },
        { R.id.w_t5_bg, R.id.w_t5_val, R.id.w_t5_lab },
        { R.id.w_t6_bg, R.id.w_t6_val, R.id.w_t6_lab },
    };

    @Override
    protected int layout() {
        return R.layout.widget_dashboard;
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        header(v, t);
        colorText(v, t.accent, R.id.w_footer);
        v.setOnClickPendingIntent(R.id.w_main, link(c, "home"));
        JSONObject d = snap != null ? snap.optJSONObject("dashboard") : null;
        JSONArray tiles = d != null ? d.optJSONArray("tiles") : null;
        v.setTextViewText(R.id.w_label, d != null ? d.optString("title") : "דשבורד");
        v.setTextViewText(R.id.w_footer, d != null ? d.optString("footer") : OPEN_APP);
        for (int i = 0; i < TILES.length; i++) {
            JSONObject tile = tiles != null ? tiles.optJSONObject(i) : null;
            // the two accents alternate between the tiles
            int color = i % 2 == 0 ? t.accent : t.accent2;
            tint(v, TILES[i][0], blend(t.card, color, 0.15f));
            v.setTextColor(TILES[i][1], color);
            v.setTextColor(TILES[i][2], t.text);
            v.setTextViewText(TILES[i][1], tile != null ? tile.optString("value") : "–");
            v.setTextViewText(TILES[i][2], tile != null ? tile.optString("label") : "");
        }
    }
}
