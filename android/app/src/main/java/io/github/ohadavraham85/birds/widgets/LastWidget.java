package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "התצפית האחרונה" — the latest finished observation. */
public class LastWidget extends BaseWidget {
    @Override
    protected int layout() {
        return R.layout.widget_last;
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        colorText(v, t.accent, R.id.w_label);
        colorText(v, t.text, R.id.w_title, R.id.w_species);
        colorText(v, t.soft, R.id.w_when);

        JSONObject l = snap != null ? snap.optJSONObject("last") : null;
        if (l == null) {
            v.setTextViewText(R.id.w_title, snap != null ? "עדיין אין תצפיות" : "");
            v.setTextViewText(R.id.w_when, "");
            v.setTextViewText(R.id.w_species, snap != null ? "" : OPEN_APP);
            v.setOnClickPendingIntent(R.id.w_main, link(c, snap != null ? "new" : "home"));
            return;
        }
        v.setTextViewText(R.id.w_title, l.optString("title"));
        v.setTextViewText(R.id.w_when, l.optString("when"));
        v.setTextViewText(R.id.w_species, l.optString("species"));
        v.setOnClickPendingIntent(R.id.w_main, link(c, "observation?id=" + enc(l.optString("id"))));
    }
}
