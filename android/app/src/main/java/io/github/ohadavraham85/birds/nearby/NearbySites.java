package io.github.ohadavraham85.birds.nearby;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.Location;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingClient;
import com.google.android.gms.location.GeofencingRequest;
import com.google.android.gms.location.LocationServices;
import io.github.ohadavraham85.birds.R;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** "אתה ליד אתר צפרות": a notification when you come within the chosen radius
 * (default 1 km) of a place where you reported observations. Uses the
 * phone's own geofencing (battery-friendly, works with the app closed).
 * The phone watches at most 100 places per app, so the nearest 99 are
 * registered, plus one wide "you moved away" fence that re-picks them. The
 * app hands over the places (src/lib/nearby-sites.ts). */
public final class NearbySites {
    static final String PREFS = "birds_nearby";
    static final String CHANNEL = "nearby-sites";
    static final String REFRESH_ID = "__refresh__";
    private static final int MAX_SITES = 99;
    private static final float REFRESH_RADIUS_M = 15000;
    /** Don't remind about the same place again within this time. */
    static final long COOLDOWN_MS = 12 * 60 * 60 * 1000L;

    private NearbySites() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean hasPermission(Context c) {
        boolean fine = ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean bg = Build.VERSION.SDK_INT < 29
            || ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
        return fine && bg;
    }

    static PendingIntent fenceIntent(Context c) {
        Intent i = new Intent(c, NearbyReceiver.class).setAction(NearbyReceiver.ACTION_FENCE);
        // the system adds the event to it, so it must be mutable
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        return PendingIntent.getBroadcast(c, 77, i, flags);
    }

    static JSONArray sites(Context c) {
        try {
            return new JSONArray(prefs(c).getString("sites", "[]"));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    static JSONObject site(Context c, String id) {
        JSONArray all = sites(c);
        for (int i = 0; i < all.length(); i++) {
            JSONObject s = all.optJSONObject(i);
            if (s != null && id.equals(s.optString("id"))) return s;
        }
        return null;
    }

    /** (Re)registers the fences around the nearest places — or removes them
     * all when turned off / not allowed. */
    @SuppressLint("MissingPermission")
    static void apply(Context c) {
        GeofencingClient client = LocationServices.getGeofencingClient(c);
        client.removeGeofences(fenceIntent(c));
        SharedPreferences p = prefs(c);
        if (!p.getBoolean("enabled", false) || !hasPermission(c)) return;
        LocationServices.getFusedLocationProviderClient(c).getLastLocation()
            .addOnSuccessListener(loc -> register(c, client, loc))
            .addOnFailureListener(e -> register(c, client, null));
    }

    @SuppressLint("MissingPermission")
    private static void register(Context c, GeofencingClient client, Location here) {
        JSONArray all = sites(c);
        List<JSONObject> list = new ArrayList<>();
        for (int i = 0; i < all.length(); i++) if (all.optJSONObject(i) != null) list.add(all.optJSONObject(i));
        if (here != null) {
            float[] d = new float[1];
            Collections.sort(list, (a, b) -> {
                Location.distanceBetween(here.getLatitude(), here.getLongitude(), a.optDouble("lat"), a.optDouble("lng"), d);
                float da = d[0];
                Location.distanceBetween(here.getLatitude(), here.getLongitude(), b.optDouble("lat"), b.optDouble("lng"), d);
                return Float.compare(da, d[0]);
            });
        }
        float radius = prefs(c).getFloat("radius", 1000f);
        List<Geofence> fences = new ArrayList<>();
        for (JSONObject s : list) {
            if (fences.size() >= MAX_SITES) break;
            fences.add(new Geofence.Builder()
                .setRequestId(s.optString("id"))
                .setCircularRegion(s.optDouble("lat"), s.optDouble("lng"), radius)
                .setExpirationDuration(Geofence.NEVER_EXPIRE)
                .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_ENTER)
                .setNotificationResponsiveness(120000)
                .build());
        }
        if (here != null && list.size() > MAX_SITES) {
            fences.add(new Geofence.Builder()
                .setRequestId(REFRESH_ID)
                .setCircularRegion(here.getLatitude(), here.getLongitude(), REFRESH_RADIUS_M)
                .setExpirationDuration(Geofence.NEVER_EXPIRE)
                .setTransitionTypes(Geofence.GEOFENCE_TRANSITION_EXIT)
                .build());
        }
        if (fences.isEmpty()) return;
        GeofencingRequest req = new GeofencingRequest.Builder()
            .setInitialTrigger(0) // not for places you're already at when this runs
            .addGeofences(fences)
            .build();
        try {
            client.addGeofences(req, fenceIntent(c))
                .addOnSuccessListener(v -> prefs(c).edit().putInt("registered", fences.size()).remove("error").apply())
                .addOnFailureListener(e -> prefs(c).edit().putInt("registered", 0).putString("error", String.valueOf(e.getMessage())).apply());
        } catch (SecurityException e) {
            prefs(c).edit().putInt("registered", 0).putString("error", "permission").apply();
        }
    }

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "ליד אתר צפרות", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("כשמגיעים קרוב למקום שבו כבר צפיתם");
        nm.createNotificationChannel(ch);
    }

    static String fmtDistance(float m) {
        return m < 1000 ? Math.round(m / 10f) * 10 + " מ'" : String.format(Locale.US, "%.1f ק\"מ", m / 1000f);
    }

    /** "אתה ליד …" — unless reminded about it lately, or muted. */
    static void notifyNear(Context c, String id, Location at) {
        SharedPreferences p = prefs(c);
        if (p.getStringSet("muted", Collections.emptySet()).contains(id)) return;
        long now = System.currentTimeMillis();
        if (now - p.getLong("last_" + id, 0) < COOLDOWN_MS) return;
        JSONObject s = site(c, id);
        if (s == null) return;
        p.edit().putLong("last_" + id, now).apply();

        String name = s.optString("name", "אתר צפרות");
        String dist = "";
        if (at != null) {
            float[] d = new float[1];
            Location.distanceBetween(at.getLatitude(), at.getLongitude(), s.optDouble("lat"), s.optDouble("lng"), d);
            dist = " (" + fmtDistance(d[0]) + ")";
        }
        String text = s.optString("text");
        ensureChannel(c);
        int nid = 5000 + Math.abs(id.hashCode() % 10000);
        String lat = String.format(Locale.US, "%.6f", s.optDouble("lat")), lng = String.format(Locale.US, "%.6f", s.optDouble("lng"));

        Intent mute = new Intent(c, NearbyReceiver.class).setAction(NearbyReceiver.ACTION_MUTE)
            .putExtra("id", id).putExtra("nid", nid);
        PendingIntent mutePi = PendingIntent.getBroadcast(c, nid, mute, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_birds)
            .setContentTitle("אתה ליד " + name + dist)
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setAutoCancel(true)
            .setContentIntent(link(c, nid, "birds://map?lat=" + lat + "&lng=" + lng + "&z=15"))
            .addAction(0, "תצפית חדשה כאן", link(c, nid + 1, "birds://new-at?lat=" + lat + "&lng=" + lng + "&name=" + Uri.encode(name)))
            .addAction(0, "לא להזכיר על המקום", mutePi);
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(nid, b.build());
    }

    private static PendingIntent link(Context c, int code, String url) {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        i.setPackage(c.getPackageName());
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
