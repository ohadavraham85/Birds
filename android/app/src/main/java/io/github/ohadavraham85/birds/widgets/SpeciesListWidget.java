package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "רשימת המינים" — Hebrew and English name of each species, the ones seen
 * first (most recently seen on top), then the rest; a tap opens the species,
 * the search button opens the species tab ready to search. */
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
        // A widget can't hold a text box — this opens the species tab with
        // its search box ready for typing.
        tint(v, R.id.w_search_bg, t.accent);
        v.setOnClickPendingIntent(R.id.w_search, link(c, "species?search=1"));
        v.setTextViewText(R.id.w_count, snap != null ? snap.optString("speciesCount") : "");
        v.setTextViewText(R.id.w_empty, snap == null ? OPEN_APP : "אין עדיין מינים ברשימה");
    }
}
