package io.github.ohadavraham85.birds.widgets;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** "רשימת המינים" — Hebrew and English name, a status chip (נצפה / לייפר /
 * מין מטרה / לא נצפה) and how often / when last seen; the chips on top
 * filter the list right on the home screen, the search button opens the
 * species tab ready to search, a tap opens the species. */
public class SpeciesListWidget extends BaseWidget {
    static final String ACTION_FILTER = "io.github.ohadavraham85.birds.SPECIES_FILTER";
    private static final String PREFS = "birds_species_widget";
    /** filter id → chip ids (bg, text, frame) and label. */
    private static final String[] FILTERS = { "all", "seen", "lifer", "target", "unseen" };
    private static final String[] LABELS = { "הכל", "נצפו", "לייפרים", "מטרה", "לא נצפו" };
    private static final int[][] CHIPS = {
        { R.id.w_f_all, R.id.w_f_all_bg, R.id.w_f_all_text },
        { R.id.w_f_seen, R.id.w_f_seen_bg, R.id.w_f_seen_text },
        { R.id.w_f_lifer, R.id.w_f_lifer_bg, R.id.w_f_lifer_text },
        { R.id.w_f_target, R.id.w_f_target_bg, R.id.w_f_target_text },
        { R.id.w_f_unseen, R.id.w_f_unseen_bg, R.id.w_f_unseen_text },
    };

    static String filterOf(Context c, int id) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("f_" + id, "all");
    }

    /** "נצפו" = every species seen at least once (lifers included). */
    static boolean matches(String filter, JSONObject s) {
        switch (filter) {
            case "seen": return s.optBoolean("seen");
            case "target": return s.optBoolean("target");
            case "lifer": case "unseen": return filter.equals(s.optString("status"));
            default: return true;
        }
    }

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
        header(v, t);
        colorText(v, t.soft, R.id.w_empty);
        v.setOnClickPendingIntent(R.id.w_label, link(c, "species"));
        // A widget can't hold a text box — this opens the species tab with
        // its search box ready for typing.
        tint(v, R.id.w_search_bg, 0xffffffff);
        v.setTextColor(R.id.w_search_text, t.accent);
        v.setOnClickPendingIntent(R.id.w_search, link(c, "species?search=1"));
        v.setTextViewText(R.id.w_count, snap != null ? snap.optString("speciesCount") : "");
        v.setTextViewText(R.id.w_empty, snap == null ? OPEN_APP : "אין מינים בסינון הזה");
    }

    @Override
    protected void fillFor(Context c, RemoteViews v, int id) {
        JSONObject snap = WidgetStore.snapshot(c);
        Theme t = new Theme(snap);
        JSONObject counts = snap != null ? snap.optJSONObject("speciesStatusCounts") : null;
        String current = filterOf(c, id);
        for (int i = 0; i < FILTERS.length; i++) {
            String f = FILTERS[i];
            int color = statusColor(f, t);
            boolean on = f.equals(current);
            int n = counts == null ? -1 : "seen".equals(f) ? counts.optInt("seen") + counts.optInt("lifer") : counts.optInt(f);
            v.setTextViewText(CHIPS[i][2], n >= 0 ? LABELS[i] + " " + n : LABELS[i]);
            v.setInt(CHIPS[i][1], "setColorFilter", on ? color : blend(t.card, color, 0.14f));
            v.setTextColor(CHIPS[i][2], on ? 0xffffffff : color);
            Intent tap = new Intent(c, SpeciesListWidget.class).setAction(ACTION_FILTER)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id).putExtra("filter", f);
            v.setOnClickPendingIntent(CHIPS[i][0], PendingIntent.getBroadcast(c, (id + ":" + f).hashCode(), tap,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
        }
    }

    @Override
    public void onReceive(Context c, Intent intent) {
        if (ACTION_FILTER.equals(intent.getAction())) {
            int id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1);
            if (id < 0) return;
            c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("f_" + id, intent.getStringExtra("filter")).apply();
            onUpdate(c, AppWidgetManager.getInstance(c), new int[] { id });
            return;
        }
        super.onReceive(c, intent);
    }

    @Override
    public void onDeleted(Context c, int[] ids) {
        SharedPreferences.Editor e = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        for (int id : ids) e.remove("f_" + id);
        e.apply();
    }
}
