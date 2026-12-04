package io.github.ohadavraham85.birds.tracker;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;

/** The app's side of TrackerService (src/lib/tracker.ts). */
@CapacitorPlugin(
    name = "BirdsTracker",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" }),
    }
)
public class BirdsTrackerPlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            call.reject("location permission", "NO_PERMISSION");
            return;
        }
        Intent i = new Intent(getContext(), TrackerService.class).setAction(TrackerService.ACTION_START);
        i.putExtra("obsId", call.getString("obsId", ""));
        i.putExtra("title", call.getString("title", ""));
        i.putExtra("detail", call.getString("detail", ""));
        ContextCompat.startForegroundService(getContext(), i);
        call.resolve();
    }

    /** New title / text for the notification while recording. */
    @PluginMethod
    public void update(PluginCall call) {
        if (!TrackerService.prefs(getContext()).getBoolean("running", false)) {
            call.resolve();
            return;
        }
        Intent i = new Intent(getContext(), TrackerService.class).setAction(TrackerService.ACTION_UPDATE);
        if (call.hasOption("title")) i.putExtra("title", call.getString("title"));
        if (call.hasOption("detail")) i.putExtra("detail", call.getString("detail"));
        ContextCompat.startForegroundService(getContext(), i);
        call.resolve();
    }

    /** Stops recording; the points stay until clear(). */
    @PluginMethod
    public void stop(PluginCall call) {
        Context c = getContext();
        if (TrackerService.prefs(c).getBoolean("running", false)) {
            c.startService(new Intent(c, TrackerService.class).setAction(TrackerService.ACTION_STOP));
            TrackerService.prefs(c).edit().putBoolean("running", false).putLong("endedAt", System.currentTimeMillis()).apply();
        }
        call.resolve(state(c, 0));
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(state(getContext(), -1));
    }

    /** Points from index `from` on (for following the route live). */
    @PluginMethod
    public void points(PluginCall call) {
        call.resolve(state(getContext(), call.getInt("from", 0)));
    }

    /** Forgets the recorded route once the app saved it. */
    @PluginMethod
    public void clear(PluginCall call) {
        Context c = getContext();
        SharedPreferences p = TrackerService.prefs(c);
        if (!p.getBoolean("running", false)) {
            //noinspection ResultOfMethodCallIgnored
            TrackerService.pointsFile(c).delete();
            p.edit().clear().apply();
        }
        call.resolve();
    }

    /** The open observation's notification while no route is recorded
     * (src/lib/active-tracking.ts). */
    @PluginMethod
    public void showActive(PluginCall call) {
        Context c = getContext();
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(LiveNotification.ACTIVE_ID, LiveNotification.active(c,
                call.getString("obsId", ""), call.getString("title", "תצפית פעילה"), call.getString("text", ""),
                call.getString("chip", "תצפית"), call.getLong("since", System.currentTimeMillis())));
        }
        call.resolve();
    }

    @PluginMethod
    public void hideActive(PluginCall call) {
        NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(LiveNotification.ACTIVE_ID);
        call.resolve();
    }

    /** What could keep notifications or the background route from working —
     * shown in Settings ← התראות (src/views/settings.ts). */
    @PluginMethod
    public void diagnostics(PluginCall call) {
        Context c = getContext();
        JSObject o = new JSObject();
        o.put("sdk", Build.VERSION.SDK_INT);
        o.put("manufacturer", Build.MANUFACTURER);
        o.put("notificationsEnabled", NotificationManagerCompat.from(c).areNotificationsEnabled());
        o.put("location", getPermissionState("location") == PermissionState.GRANTED);
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        o.put("batteryUnrestricted", pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        boolean exact = true;
        if (Build.VERSION.SDK_INT >= 31) {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            exact = am != null && am.canScheduleExactAlarms();
        }
        o.put("exactAlarms", exact);
        JSObject channels = new JSObject();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                for (NotificationChannel ch : nm.getNotificationChannels()) channels.put(ch.getId(), ch.getImportance());
            }
        }
        o.put("channels", channels);
        o.put("promotedAllowed", LiveNotification.promotedAllowed(c));
        JSArray shown = new JSArray();
        if (Build.VERSION.SDK_INT >= 23) {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) for (android.service.notification.StatusBarNotification n : nm.getActiveNotifications()) shown.put(n.getId());
        }
        o.put("shown", shown);
        o.put("lastError", TrackerService.prefs(c).getString("lastError", ""));
        o.put("tracker", state(c, -1));
        call.resolve(o);
    }

    /** Opens the phone's own settings page: "notifications", "battery" or "app". */
    @PluginMethod
    public void openSettings(PluginCall call) {
        Context c = getContext();
        String what = call.getString("what", "app");
        Intent i;
        if ("notifications".equals(what) && Build.VERSION.SDK_INT >= 26) {
            i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, c.getPackageName());
        } else if ("battery".equals(what)) {
            i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + c.getPackageName()));
        } else if ("promoted".equals(what) && Build.VERSION.SDK_INT >= 36) {
            i = new Intent("android.settings.APP_NOTIFICATION_PROMOTION_SETTINGS").putExtra(Settings.EXTRA_APP_PACKAGE, c.getPackageName());
        } else if ("alarms".equals(what) && Build.VERSION.SDK_INT >= 31) {
            i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + c.getPackageName()));
        } else {
            i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + c.getPackageName()));
        }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            c.startActivity(i);
        } catch (Exception e) {
            c.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + c.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve();
    }

    /** from < 0: no points, just the state. */
    static JSObject state(Context c, int from) {
        SharedPreferences p = TrackerService.prefs(c);
        JSObject o = new JSObject();
        o.put("running", p.getBoolean("running", false));
        o.put("obsId", p.getString("obsId", ""));
        o.put("startedAt", p.getLong("startedAt", 0));
        o.put("endedAt", p.getLong("endedAt", 0));
        o.put("distance", p.getFloat("distance", 0f));
        o.put("count", p.getInt("count", 0));
        if (from >= 0) {
            JSArray pts = new JSArray();
            File f = TrackerService.pointsFile(c);
            int index = 0;
            if (f.exists()) {
                try (BufferedReader r = new BufferedReader(new FileReader(f))) {
                    String line;
                    while ((line = r.readLine()) != null) {
                        if (index++ < from) continue;
                        String[] parts = line.split(",");
                        if (parts.length < 3) continue;
                        JSObject pt = new JSObject();
                        pt.put("lat", Double.parseDouble(parts[0]));
                        pt.put("lng", Double.parseDouble(parts[1]));
                        pt.put("t", Long.parseLong(parts[2].trim()));
                        pts.put(pt);
                    }
                } catch (Exception ignored) {
                    // a half-written last line — the rest is still good
                }
            }
            o.put("points", pts);
            o.put("total", index);
        }
        return o;
    }

}
