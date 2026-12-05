package io.github.ohadavraham85.birds.widgets;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Called by src/lib/widgets.ts: stores the ready-made snapshot (and the
 * "ציפור היום" picture, when it changed) and redraws every widget. */
@CapacitorPlugin(name = "BirdsWidgets")
public class BirdsWidgetsPlugin extends Plugin {
    @PluginMethod
    public void update(PluginCall call) {
        String snapshot = call.getString("snapshot");
        if (snapshot == null) {
            call.reject("missing snapshot");
            return;
        }
        try {
            // null = picture unchanged, "" = no picture any more
            WidgetStore.save(getContext(), snapshot, call.getString("birdImage"));
            BaseWidget.refreshAll(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("widgets update failed", e);
        }
    }

    /** The widgets by the names the app uses (src/views/settings.ts). */
    private static Class<?> widgetClass(String kind) {
        switch (kind) {
            case "active": return ActiveWidget.class;
            case "observations": return LastWidget.class;
            case "species-list": return SpeciesListWidget.class;
            case "dashboard": return SpeciesWidget.class;
            case "bird": return BirdWidget.class;
            case "map": return MapWidget.class;
            case "voice": return VoiceWidget.class;
            default: return null;
        }
    }

    private static final String[] KINDS = { "active", "observations", "species-list", "dashboard", "bird", "map", "voice" };

    /** Which widgets the phone knows about, how many of each are placed,
     * and whether the app may put one on the home screen itself. */
    @PluginMethod
    public void providers(PluginCall call) {
        Context c = getContext();
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        JSObject o = new JSObject();
        JSArray known = new JSArray();
        if (Build.VERSION.SDK_INT >= 26) {
            for (AppWidgetProviderInfo info : m.getInstalledProvidersForPackage(c.getPackageName(), null)) {
                for (String k : KINDS) if (info.provider.getClassName().equals(widgetClass(k).getName())) known.put(k);
            }
        }
        JSObject placed = new JSObject();
        for (String k : KINDS) placed.put(k, m.getAppWidgetIds(new ComponentName(c, widgetClass(k))).length);
        o.put("known", known);
        o.put("placed", placed);
        o.put("canPin", Build.VERSION.SDK_INT >= 26 && m.isRequestPinAppWidgetSupported());
        call.resolve(o);
    }

    /** Asks the home screen to add this widget (the phone shows its own
     * "add to home screen" confirmation). */
    @PluginMethod
    public void pin(PluginCall call) {
        Class<?> cls = widgetClass(call.getString("kind", ""));
        if (cls == null || Build.VERSION.SDK_INT < 26) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        Context c = getContext();
        boolean ok = AppWidgetManager.getInstance(c).requestPinAppWidget(new ComponentName(c, cls), null, null);
        call.resolve(new JSObject().put("ok", ok));
    }
}
