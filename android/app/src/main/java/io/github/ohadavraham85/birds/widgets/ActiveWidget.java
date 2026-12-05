package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.view.View;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "תצפית פעילה" — the ongoing observation, with buttons for a new
 * observation and the voice assistant. */
public class ActiveWidget extends BaseWidget {
    @Override
    protected int layout() {
        return R.layout.widget_active;
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        header(v, t);
        colorText(v, t.accent, R.id.w_subtitle);
        colorText(v, t.text, R.id.w_species);
        tint(v, R.id.w_btn_new_bg, t.accent);
        tint(v, R.id.w_btn_va_bg, t.accent2);
        v.setOnClickPendingIntent(R.id.w_btn_new, link(c, "new"));
        v.setOnClickPendingIntent(R.id.w_btn_va, link(c, "assistant"));

        JSONObject a = snap != null ? snap.optJSONObject("active") : null;
        if (a != null) {
            tint(v, R.id.w_dot, 0xffff5252);
            v.setViewVisibility(R.id.w_dot, View.VISIBLE);
            v.setTextViewText(R.id.w_label, a.optString("title"));
            v.setTextViewText(R.id.w_count, "תצפית פעילה");
            v.setTextViewText(R.id.w_subtitle, a.optString("subtitle"));
            v.setTextViewText(R.id.w_species, a.optString("species"));
            v.setOnClickPendingIntent(R.id.w_body, link(c, "observation?id=" + enc(a.optString("id"))));
            v.setOnClickPendingIntent(R.id.w_head, link(c, "observation?id=" + enc(a.optString("id"))));
        } else {
            v.setViewVisibility(R.id.w_dot, View.GONE);
            v.setTextViewText(R.id.w_label, "אין תצפית פעילה");
            v.setTextViewText(R.id.w_count, "");
            v.setTextViewText(R.id.w_subtitle, snap != null ? snap.optString("updated") : "");
            v.setTextViewText(R.id.w_species, snap != null ? "אפשר לפתוח תצפית חדשה או לומר לעוזר הקולי \"תפתח תצפית\"" : OPEN_APP);
            v.setOnClickPendingIntent(R.id.w_body, link(c, "home"));
            v.setOnClickPendingIntent(R.id.w_head, link(c, "home"));
        }
    }
}
