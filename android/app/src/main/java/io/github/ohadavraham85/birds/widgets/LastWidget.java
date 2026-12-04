package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONArray;
import org.json.JSONObject;

/** "התצפיות שלי" — a scrolling list of the observations (an ongoing one on
 * top), with a "+" button for a new observation. (The class keeps its old
 * name so a widget already on the home screen turns into this one.) */
public class LastWidget extends BaseWidget {
    @Override
    protected int layout() {
        return R.layout.widget_obs_list;
    }

    @Override
    protected String listKind() {
        return "obs";
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        colorText(v, t.text, R.id.w_label);
        colorText(v, t.soft, R.id.w_count, R.id.w_empty);
        tint(v, R.id.w_add_bg, t.accent);
        v.setOnClickPendingIntent(R.id.w_add, link(c, "new"));
        v.setOnClickPendingIntent(R.id.w_label, link(c, "journal"));
        JSONArray list = snap != null ? snap.optJSONArray("observations") : null;
        v.setTextViewText(R.id.w_count, list != null && list.length() > 0 ? String.valueOf(list.length() >= 60 ? "60 אחרונות" : list.length()) : "");
        v.setTextViewText(R.id.w_empty, snap == null ? OPEN_APP : "עדיין אין תצפיות — לחצו על + כדי להוסיף");
    }
}
