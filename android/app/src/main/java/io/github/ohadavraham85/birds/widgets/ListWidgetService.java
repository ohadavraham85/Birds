package io.github.ohadavraham85.birds.widgets;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import io.github.ohadavraham85.birds.R;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/** Rows of the scrolling widgets: "התצפיות שלי" (kind "obs") and
 * "רשימת המינים" (kind "species"), read from the snapshot the app saved. */
public class ListWidgetService extends RemoteViewsService {
    static final String EXTRA_KIND = "kind";

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new Factory(getApplicationContext(), intent.getStringExtra(EXTRA_KIND),
            intent.getIntExtra(android.appwidget.AppWidgetManager.EXTRA_APPWIDGET_ID, -1));
    }

    private static final class Row {
        String title, sub, extra, link, status, statusLabel;
        boolean highlight, dim;
    }

    private static final class Factory implements RemoteViewsFactory {
        private final Context c;
        private final String kind;
        private final int widgetId;
        private final List<Row> rows = new ArrayList<>();
        private BaseWidget.Theme theme = new BaseWidget.Theme(null);

        Factory(Context c, String kind, int widgetId) {
            this.c = c;
            this.kind = kind == null ? "obs" : kind;
            this.widgetId = widgetId;
        }

        @Override public void onCreate() {}

        @Override
        public void onDataSetChanged() {
            rows.clear();
            JSONObject snap = WidgetStore.snapshot(c);
            theme = new BaseWidget.Theme(snap);
            if (snap == null) return;
            if (kind.equals("species")) {
                String filter = SpeciesListWidget.filterOf(c, widgetId);
                JSONArray list = snap.optJSONArray("speciesList");
                for (int i = 0; list != null && i < list.length(); i++) {
                    JSONObject s = list.optJSONObject(i);
                    if (s == null || !SpeciesListWidget.matches(filter, s)) continue;
                    Row r = new Row();
                    // "label" is how it's titled (English first in the Tanzania list); "name" is the species' key
                    r.title = s.optString("label", s.optString("name"));
                    r.sub = s.optString("en"); // the other name under it
                    r.extra = s.optString("badge");
                    r.dim = !s.optBoolean("seen");
                    // a target species shows in the target color, whatever its status
                    r.status = s.optBoolean("target") ? "target" : s.optString("status");
                    r.statusLabel = s.optString("statusLabel");
                    r.link = "birds://species?name=" + BaseWidget.enc(s.optString("name"));
                    rows.add(r);
                }
            } else {
                JSONArray list = snap.optJSONArray("observations");
                for (int i = 0; list != null && i < list.length(); i++) {
                    JSONObject o = list.optJSONObject(i);
                    if (o == null) continue;
                    Row r = new Row();
                    r.title = o.optString("title");
                    r.extra = o.optString("when");
                    r.sub = o.optString("species");
                    r.highlight = o.optBoolean("active") || o.optBoolean("draft");
                    if (o.optBoolean("draft")) { r.status = "draft"; r.statusLabel = "לא נשמרה"; }
                    else if (r.highlight) { r.status = "active"; r.statusLabel = "פעילה"; }
                    // an unsaved one from the form opens back in the form
                    r.link = o.has("link") ? o.optString("link") : "birds://observation?id=" + BaseWidget.enc(o.optString("id"));
                    rows.add(r);
                }
            }
        }

        @Override public void onDestroy() { rows.clear(); }
        @Override public int getCount() { return rows.size(); }

        @Override
        public RemoteViews getViewAt(int position) {
            RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget_row);
            if (position >= rows.size()) return v;
            Row r = rows.get(position);
            int mark = "active".equals(r.status) ? 0xff2e7d32
                : "draft".equals(r.status) ? 0xffe0661b
                : r.status != null ? BaseWidget.statusColor(r.status, theme) : theme.accent;
            v.setInt(R.id.row_bg, "setColorFilter", BaseWidget.blend(theme.card, mark, r.highlight ? 0.2f : 0.1f));
            v.setInt(R.id.row_stripe, "setColorFilter", mark);
            v.setTextViewText(R.id.row_title, r.title);
            v.setTextViewText(R.id.row_sub, r.sub);
            v.setTextColor(R.id.row_title, r.dim ? theme.soft : theme.text);
            v.setTextColor(R.id.row_sub, theme.soft);
            if (r.extra != null && !r.extra.isEmpty()) {
                v.setTextViewText(R.id.row_extra, r.extra);
                v.setTextColor(R.id.row_extra, mark);
                v.setViewVisibility(R.id.row_extra, View.VISIBLE);
            } else {
                v.setViewVisibility(R.id.row_extra, View.GONE);
            }
            if (r.statusLabel != null && !r.statusLabel.isEmpty()) {
                v.setTextViewText(R.id.row_chip_text, r.statusLabel);
                v.setInt(R.id.row_chip_bg, "setColorFilter", mark);
                v.setViewVisibility(R.id.row_chip, View.VISIBLE);
            } else {
                v.setViewVisibility(R.id.row_chip, View.GONE);
            }
            Intent fill = new Intent();
            fill.setData(Uri.parse(r.link));
            v.setOnClickFillInIntent(R.id.row_root, fill);
            return v;
        }

        @Override public RemoteViews getLoadingView() { return null; }
        @Override public int getViewTypeCount() { return 1; }
        @Override public long getItemId(int position) { return position; }
        @Override public boolean hasStableIds() { return false; }
    }
}
