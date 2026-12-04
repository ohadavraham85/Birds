package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "המינים שלי" — how many species were seen, and the lifers / target /
 * seen-only-abroad counts, the same figures as the home screen's card. */
public class SpeciesWidget extends BaseWidget {
    @Override
    protected int layout() {
        return R.layout.widget_species;
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        colorText(v, t.soft, R.id.w_label, R.id.w_percent, R.id.w_lifers_label, R.id.w_target_label, R.id.w_foreign_label);
        colorText(v, t.accent, R.id.w_seen);
        colorText(v, t.text, R.id.w_seen_label, R.id.w_lifers, R.id.w_target, R.id.w_foreign);
        v.setOnClickPendingIntent(R.id.w_main, link(c, "home"));

        JSONObject s = snap != null ? snap.optJSONObject("species") : null;
        if (s == null) {
            v.setTextViewText(R.id.w_seen, "–");
            v.setTextViewText(R.id.w_percent, OPEN_APP);
            return;
        }
        v.setTextViewText(R.id.w_seen, String.valueOf(s.optInt("seen")));
        int total = s.optInt("total");
        v.setTextViewText(R.id.w_percent, total > 0 ? s.optInt("percent") + "% מתוך " + total + " ברשימה" : "");
        v.setTextViewText(R.id.w_lifers, String.valueOf(s.optInt("lifers")));
        v.setTextViewText(R.id.w_target, String.valueOf(s.optInt("target")));
        v.setTextViewText(R.id.w_foreign, String.valueOf(s.optInt("foreign")));
    }
}
