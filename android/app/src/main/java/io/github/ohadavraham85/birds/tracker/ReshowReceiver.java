package io.github.ohadavraham85.birds.tracker;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/** Android 14+ lets the user swipe away even an ongoing notification. While
 * the observation is still open (or its route still recorded) it's put right
 * back; once the observation is closed nothing is remembered, so nothing
 * comes back. */
public class ReshowReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if ("tracking".equals(intent.getStringExtra("what"))) {
            if (TrackerService.prefs(c).getBoolean("running", false)) {
                nm.notify(TrackerService.NOTIFICATION_ID, TrackerService.notificationFor(c));
            }
            return;
        }
        String what = intent.getStringExtra("what");
        if (what != null && what.startsWith("active:")) {
            String listed = what.substring(7);
            // one of several open observations — or the single one
            LiveNotification.reshowListItem(c, listed);
            SharedPreferences single = LiveNotification.activePrefs(c);
            if (!listed.equals(single.getString("obsId", null))) return;
        }
        SharedPreferences p = LiveNotification.activePrefs(c);
        String obsId = p.getString("obsId", null);
        if (obsId == null) return;
        nm.notify(LiveNotification.ACTIVE_ID, LiveNotification.active(c, obsId,
            p.getString("title", "תצפית פעילה"), p.getString("text", ""), p.getString("chip", "תצפית"),
            p.getLong("since", System.currentTimeMillis())));
    }
}
