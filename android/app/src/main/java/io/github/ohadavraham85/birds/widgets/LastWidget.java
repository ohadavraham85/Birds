package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONArray;
import org.json.JSONObject;

/** "התצפיות שלי" — a scrolling list of the observations (an ongoing one on
 * top, marked "פעילה"), with buttons for the voice assistant and a new observation. (The class
 * keeps its old name so a widget already on the home screen turns into this one.) */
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
        header(v, t);
        colorText(v, t.soft, R.id.w_empty);
        tint(v, R.id.w_add_bg, 0xffffffff);
        v.setTextColor(R.id.w_add_text, t.accent);
        v.setOnClickPendingIntent(R.id.w_add, link(c, "new"));
        tint(v, R.id.w_voice_bg, 0xffffffff);
        tint(v, R.id.w_voice_icon, t.accent);
        v.setTextColor(R.id.w_voice_text, t.accent);
        v.setOnClickPendingIntent(R.id.w_voice, link(c, "voice"));
        v.setOnClickPendingIntent(R.id.w_label, link(c, "journal"));
        JSONArray list = snap != null ? snap.optJSONArray("observations") : null;
        int n = list != null ? list.length() : 0;
        v.setTextViewText(R.id.w_count, n == 0 ? "" : n >= 60 ? "60 אחרונות" : String.valueOf(n));
        v.setTextViewText(R.id.w_empty, snap == null ? OPEN_APP : "עדיין אין תצפיות — לחצו על + כדי להוסיף");
    }
}
