package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "רשימת המינים" — the species seen (most recently seen first), then the
 * rest of the list; a tap opens the species. */
public class SpeciesListWidget extends BaseWidget {
    @Override
    protected int layout() {
        return R.layout.widget_species_list;
    }

    @Override
    protected String listKind() {
        return "species";
    }

    @Override
    protected void fill(Context c, RemoteViews v, JSONObject snap, Theme t) {
        colorText(v, t.text, R.id.w_label);
        colorText(v, t.soft, R.id.w_count, R.id.w_empty);
        v.setOnClickPendingIntent(R.id.w_label, link(c, "species"));
        v.setTextViewText(R.id.w_count, snap != null ? snap.optString("speciesCount") : "");
        v.setTextViewText(R.id.w_empty, snap == null ? OPEN_APP : "אין עדיין מינים ברשימה");
    }
}
