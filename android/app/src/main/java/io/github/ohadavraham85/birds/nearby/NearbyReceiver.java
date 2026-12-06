package io.github.ohadavraham85.birds.nearby;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import com.google.android.gms.location.Geofence;
import com.google.android.gms.location.GeofencingEvent;
import java.util.HashSet;
import java.util.Set;

/** Fences crossed (→ "אתה ליד …"), "לא להזכיר על המקום", and putting the
 * fences back after a restart or an app update (the phone forgets them). */
public class NearbyReceiver extends BroadcastReceiver {
    static final String ACTION_FENCE = "io.github.ohadavraham85.birds.NEARBY_FENCE";
    static final String ACTION_MUTE = "io.github.ohadavraham85.birds.NEARBY_MUTE";

    @Override
    public void onReceive(Context c, Intent intent) {
        String action = intent.getAction();
        if (ACTION_MUTE.equals(action)) {
            SharedPreferences p = NearbySites.prefs(c);
            Set<String> muted = new HashSet<>(p.getStringSet("muted", new HashSet<>()));
            muted.add(intent.getStringExtra("id"));
            p.edit().putStringSet("muted", muted).apply();
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(intent.getIntExtra("nid", 0));
            return;
        }
        if (ACTION_FENCE.equals(action)) {
            GeofencingEvent e = GeofencingEvent.fromIntent(intent);
            if (e == null || e.hasError() || e.getTriggeringGeofences() == null) return;
            for (Geofence g : e.getTriggeringGeofences()) {
                if (NearbySites.REFRESH_ID.equals(g.getRequestId())) {
                    NearbySites.apply(c); // moved far — pick the nearest places again
                } else if (e.getGeofenceTransition() == Geofence.GEOFENCE_TRANSITION_ENTER) {
                    NearbySites.notifyNear(c, g.getRequestId(), e.getTriggeringLocation());
                }
            }
            return;
        }
        // BOOT_COMPLETED / MY_PACKAGE_REPLACED
        NearbySites.apply(c);
    }
}
