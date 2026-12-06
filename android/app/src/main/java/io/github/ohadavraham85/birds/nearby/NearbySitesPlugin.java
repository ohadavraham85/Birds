package io.github.ohadavraham85.birds.nearby;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.HashSet;

/** The app's side of NearbySites (src/lib/nearby-sites.ts). */
@CapacitorPlugin(
    name = "NearbySites",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "background", strings = { "android.permission.ACCESS_BACKGROUND_LOCATION" }),
    }
)
public class NearbySitesPlugin extends Plugin {

    /** The places (id, name, lat, lng, text) — replaces the earlier list. */
    @PluginMethod
    public void setSites(PluginCall call) {
        String sites = call.getString("sites", "[]");
        NearbySites.prefs(getContext()).edit().putString("sites", sites).apply();
        NearbySites.apply(getContext());
        call.resolve();
    }

    @PluginMethod
    public void configure(PluginCall call) {
        SharedPreferences.Editor e = NearbySites.prefs(getContext()).edit();
        if (call.hasOption("enabled")) e.putBoolean("enabled", Boolean.TRUE.equals(call.getBoolean("enabled")));
        if (call.hasOption("radius")) e.putFloat("radius", call.getFloat("radius", 1000f));
        if (Boolean.TRUE.equals(call.getBoolean("clearMuted", false))) e.putStringSet("muted", new HashSet<>());
        e.apply();
        NearbySites.apply(getContext());
        call.resolve(state());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(state());
    }

    /** Foreground location first, then "all the time" (Android asks those
     * separately; from Android 11 the second opens the app's location page). */
    @PluginMethod
    public void requestBackground(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "afterLocation");
        } else {
            afterLocation(call);
        }
    }

    @PermissionCallback
    private void afterLocation(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED || Build.VERSION.SDK_INT < 29
            || getPermissionState("background") == PermissionState.GRANTED) {
            done(call);
            return;
        }
        requestPermissionForAlias("background", call, "done");
    }

    @PermissionCallback
    private void done(PluginCall call) {
        NearbySites.apply(getContext());
        call.resolve(state());
    }

    private JSObject state() {
        Context c = getContext();
        SharedPreferences p = NearbySites.prefs(c);
        JSObject o = new JSObject();
        o.put("enabled", p.getBoolean("enabled", false));
        o.put("radius", p.getFloat("radius", 1000f));
        o.put("permission", NearbySites.hasPermission(c));
        o.put("foreground", getPermissionState("location") == PermissionState.GRANTED);
        o.put("sites", NearbySites.sites(c).length());
        o.put("registered", p.getInt("registered", 0));
        o.put("muted", p.getStringSet("muted", new HashSet<>()).size());
        o.put("error", p.getString("error", ""));
        return o;
    }
}
