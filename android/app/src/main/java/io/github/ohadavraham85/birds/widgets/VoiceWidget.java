package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "עוזר קולי" — one tap opens the voice assistant with the microphone
 * already listening; shows the open observation, if there is one. */
public class VoiceWidget extends BaseWidget {
    @Override
    protected int layout() {
        return R.layout.widget_voice;
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        header(v, t);
        v.setOnClickPendingIntent(R.id.w_main, link(c, "assistant?listen=1"));
        JSONObject a = snap != null ? snap.optJSONObject("active") : null;
        v.setTextViewText(R.id.w_sub, a != null
            ? "פעילה: " + a.optString("title") + " · לחצו ואמרו מה ראיתם"
            : "לחצו ואמרו למשל: \"תפתח תצפית בעמק החולה\"");
    }
}
