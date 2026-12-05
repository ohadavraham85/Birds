package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.graphics.Bitmap;
import android.view.View;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "ציפור היום" — the day's species, with your own photo of it if you have one. */
public class BirdWidget extends BaseWidget {
    @Override
    protected int layout() {
        return R.layout.widget_bird;
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        header(v, t);
        colorText(v, t.text, R.id.w_name);
        colorText(v, t.soft, R.id.w_en);
        colorText(v, t.accent, R.id.w_line);

        JSONObject b = snap != null ? snap.optJSONObject("bird") : null;
        if (b == null) {
            v.setTextViewText(R.id.w_name, snap != null ? "אין עדיין מינים ברשימה" : "");
            v.setTextViewText(R.id.w_line, snap != null ? "" : OPEN_APP);
            v.setViewVisibility(R.id.w_photo, View.GONE);
            v.setOnClickPendingIntent(R.id.w_main, link(c, "home"));
            return;
        }
        v.setTextViewText(R.id.w_name, b.optString("name"));
        v.setTextViewText(R.id.w_en, b.optString("en"));
        v.setTextViewText(R.id.w_line, b.optString("line"));
        Bitmap photo = WidgetStore.birdImage(c);
        if (photo != null) {
            v.setImageViewBitmap(R.id.w_photo, photo);
            v.setViewVisibility(R.id.w_photo, View.VISIBLE);
        } else {
            v.setViewVisibility(R.id.w_photo, View.GONE);
        }
        v.setOnClickPendingIntent(R.id.w_main, link(c, "species?name=" + enc(b.optString("name"))));
    }
}
