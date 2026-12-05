package io.github.ohadavraham85.birds.widgets;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.widget.RemoteViews;
import io.github.ohadavraham85.birds.R;
import org.json.JSONObject;

/** Shared by the four home-screen widgets. Each one only lays out texts the
 * app already prepared (see src/lib/widgets.ts), in the app's colors, and
 * opens a screen of the app through a birds://… link when tapped. */
abstract class BaseWidget extends AppWidgetProvider {

    /** The app's current color set (falls back to "אוקיינוס"). */
    static final class Theme {
        final int card, text, soft, accent, accent2;

        Theme(JSONObject snap) {
            JSONObject t = snap != null ? snap.optJSONObject("theme") : null;
            card = color(t, "card", "#ffffff");
            text = color(t, "text", "#0d2b3e");
            accent = color(t, "accent", "#0a6fb5");
            accent2 = color(t, "accent2", "#00a6c7");
            soft = (text & 0x00ffffff) | 0xa6000000;
        }

        private static int color(JSONObject t, String key, String fallback) {
            try {
                return Color.parseColor(t != null ? t.optString(key, fallback) : fallback);
            } catch (Exception e) {
                return Color.parseColor(fallback);
            }
        }
    }

    protected abstract int layout();

    /** Fills the views; snap is null before the app's first run. */
    protected abstract void fill(Context c, RemoteViews v, JSONObject snap, Theme t);

    @Override
    public void onUpdate(Context c, AppWidgetManager manager, int[] ids) {
        for (int id : ids) {
            RemoteViews views = render(c);
            perWidget(c, views, id);
            manager.updateAppWidget(id, views);
        }
        if (listKind() != null) manager.notifyAppWidgetViewDataChanged(ids, R.id.w_list);
    }

    /** "obs" / "species" for the scrolling widgets (ListWidgetService). */
    protected String listKind() {
        return null;
    }

    /** Connects a scrolling widget's list to its rows and their taps. */
    private void perWidget(Context c, RemoteViews v, int id) {
        String kind = listKind();
        if (kind == null) return;
        Intent svc = new Intent(c, ListWidgetService.class);
        svc.putExtra(ListWidgetService.EXTRA_KIND, kind);
        svc.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id);
        svc.setData(Uri.parse(svc.toUri(Intent.URI_INTENT_SCHEME)));
        v.setRemoteAdapter(R.id.w_list, svc);
        v.setEmptyView(R.id.w_list, R.id.w_empty);
        // Each row fills in its own birds://… address (setOnClickFillInIntent).
        Intent template = new Intent(Intent.ACTION_VIEW);
        template.setPackage(c.getPackageName());
        template.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (android.os.Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        v.setPendingIntentTemplate(R.id.w_list, PendingIntent.getActivity(c, ("list-" + kind + id).hashCode(), template, flags));
    }

    /** a mixed toward b by t (0…1), opaque. */
    static int blend(int a, int b, float t) {
        int r = Math.round(Color.red(a) + (Color.red(b) - Color.red(a)) * t);
        int g = Math.round(Color.green(a) + (Color.green(b) - Color.green(a)) * t);
        int bl = Math.round(Color.blue(a) + (Color.blue(b) - Color.blue(a)) * t);
        return Color.rgb(r, g, bl);
    }

    RemoteViews render(Context c) {
        JSONObject snap = WidgetStore.snapshot(c);
        Theme t = new Theme(snap);
        RemoteViews v = new RemoteViews(c.getPackageName(), layout());
        v.setInt(R.id.widget_bg, "setColorFilter", t.card);
        v.setInt(R.id.widget_bg, "setImageAlpha", 242);
        fill(c, v, snap, t);
        return v;
    }

    void updateAll(Context c) {
        AppWidgetManager manager = AppWidgetManager.getInstance(c);
        int[] ids = manager.getAppWidgetIds(new ComponentName(c, getClass()));
        if (ids.length > 0) onUpdate(c, manager, ids);
    }

    static void refreshAll(Context c) {
        BaseWidget[] all = { new ActiveWidget(), new SpeciesWidget(), new BirdWidget(), new LastWidget(), new SpeciesListWidget(), new MapWidget() };
        for (BaseWidget w : all) w.updateAll(c);
    }

    /** A tap that opens the app on birds://<target>. */
    static PendingIntent link(Context c, String target) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("birds://" + target));
        intent.setPackage(c.getPackageName());
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, target.hashCode(), intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static String enc(String s) {
        return Uri.encode(s == null ? "" : s);
    }

    /** Colors the text views of a widget. */
    static void colorText(RemoteViews v, int color, int... ids) {
        for (int id : ids) v.setTextColor(id, color);
    }

    static void tint(RemoteViews v, int imageId, int color) {
        v.setInt(imageId, "setColorFilter", color);
    }

    static final String OPEN_APP = "פתחו את האפליקציה פעם אחת כדי לטעון את הנתונים";
}
