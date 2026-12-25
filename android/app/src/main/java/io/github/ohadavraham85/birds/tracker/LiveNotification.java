package io.github.ohadavraham85.birds.tracker;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import io.github.ohadavraham85.birds.R;

/** The notification of an open observation — with or without its route
 * being recorded (TrackerService). Shown in the main section of the shade
 * with an icon in the status bar (not tucked under "silent"), without a
 * sound, and on Android 16+ promoted to a Live Update: a chip at the top of
 * the screen (Samsung: the Now Bar) and prominent on the lock screen. */
final class LiveNotification {
    static final String CHANNEL = "observation-live";
    /** The open observation while no route is recorded. */
    static final int ACTIVE_ID = 1001;

    private LiveNotification() {}

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        // earlier, quieter channels — their importance can't be raised in place
        nm.deleteNotificationChannel("tracking");
        nm.deleteNotificationChannel("active-obs");
        if (nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "תצפית פתוחה ומסלול", NotificationManager.IMPORTANCE_DEFAULT);
        ch.setDescription("ההתראה הקבועה בזמן שתצפית פתוחה או שמסלול מוקלט");
        ch.setSound(null, null);
        ch.enableVibration(false);
        ch.setShowBadge(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);
    }

    /** Android 16+: the user may turn Live Updates off for the app. */
    static boolean promotedAllowed(Context c) {
        if (Build.VERSION.SDK_INT < 36) return true;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        return nm != null && nm.canPostPromotedNotifications();
    }

    static PendingIntent link(Context c, int code, String url) {
        // "הוספה בקול" opens the floating assistant, not the whole app
        if ("birds://voice".equals(url)) {
            return PendingIntent.getActivity(c, code, io.github.ohadavraham85.birds.VoiceFloatActivity.intent(c),
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        }
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        i.setPackage(c.getPackageName());
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Opens the app where it was (for the form's recording). */
    static PendingIntent openApp(Context c) {
        Intent i = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (i == null) i = new Intent();
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, 9, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static NotificationCompat.Builder builder(Context c, String title, String text, String bigText, String chip, long since) {
        ensureChannel(c);
        return new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_birds)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(bigText))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(true)
            .setWhen(since)
            .setUsesChronometer(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setRequestPromotedOngoing(true)
            .setShortCriticalText(chip);
    }

    /** Fired when the user swipes the notification away (ReshowReceiver). */
    static PendingIntent reshow(Context c, String what) {
        Intent i = new Intent(c, ReshowReceiver.class).putExtra("what", what);
        return PendingIntent.getBroadcast(c, what.hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static SharedPreferences activePrefs(Context c) {
        return c.getSharedPreferences("birds_live", Context.MODE_PRIVATE);
    }

    /** Shows the open observation's notification and remembers it, so it can
     * come back if swiped away while the observation is still open. */
    static void showActive(Context c, String obsId, String title, String text, String chip, long since) {
        activePrefs(c).edit().putString("obsId", obsId).putString("title", title).putString("text", text)
            .putString("chip", chip).putLong("since", since).apply();
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(ACTIVE_ID, active(c, obsId, title, text, chip, since));
    }

    static void hideActive(Context c) {
        activePrefs(c).edit().clear().apply();
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(ACTIVE_ID);
        showList(c, new org.json.JSONArray());
    }

    /* ---------- several open observations: one notification each ---------- */

    /** A stable notification id per observation (or unsaved form). */
    static int idFor(String obsId) {
        return 1100 + (obsId.hashCode() & 0x3fff);
    }

    static SharedPreferences listPrefs(Context c) {
        return c.getSharedPreferences("birds_live_list", Context.MODE_PRIVATE);
    }

    /** Shows each open observation in its own notification (items: obsId, title,
     * text, chip, since), removes the ones no longer open, and remembers them
     * so a swiped-away one comes back while it's still open. */
    static void showList(Context c, org.json.JSONArray items) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        // the single notification is replaced by the list
        nm.cancel(ACTIVE_ID);
        activePrefs(c).edit().clear().apply();
        SharedPreferences p = listPrefs(c);
        java.util.Set<String> before = new java.util.HashSet<>();
        try {
            org.json.JSONArray old = new org.json.JSONArray(p.getString("items", "[]"));
            for (int i = 0; i < old.length(); i++) before.add(old.getJSONObject(i).optString("obsId"));
        } catch (org.json.JSONException ignored) { }
        java.util.Set<String> now = new java.util.HashSet<>();
        for (int i = 0; i < items.length(); i++) {
            org.json.JSONObject o = items.optJSONObject(i);
            if (o == null) continue;
            String obsId = o.optString("obsId");
            now.add(obsId);
            nm.notify(idFor(obsId), active(c, obsId, o.optString("title"), o.optString("text"), o.optString("chip", "תצפית"),
                o.optLong("since", System.currentTimeMillis())));
        }
        for (String gone : before) if (!now.contains(gone)) nm.cancel(idFor(gone));
        p.edit().putString("items", items.toString()).apply();
    }

    /** A swiped-away notification of the list, put back. */
    static void reshowListItem(Context c, String obsId) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        try {
            org.json.JSONArray items = new org.json.JSONArray(listPrefs(c).getString("items", "[]"));
            for (int i = 0; i < items.length(); i++) {
                org.json.JSONObject o = items.getJSONObject(i);
                if (!obsId.equals(o.optString("obsId"))) continue;
                nm.notify(idFor(obsId), active(c, obsId, o.optString("title"), o.optString("text"), o.optString("chip", "תצפית"),
                    o.optLong("since", System.currentTimeMillis())));
            }
        } catch (org.json.JSONException ignored) { }
    }

    /** The open observation, no route recorded. */
    static Notification active(Context c, String obsId, String title, String text, String chip, long since) {
        // each open observation has its own notification: its own swipe-back
        String what = "active:" + obsId;
        if (obsId.startsWith("draft:")) {
            // an observation left unsaved in the form: a tap (or the button) goes back to it
            String d = Uri.encode(obsId.substring(6));
            return builder(c, title, text, text, chip, since)
                .setDeleteIntent(reshow(c, what))
                .setContentIntent(link(c, 11, "birds://draft?id=" + d))
                .addAction(0, "המשך התצפית", link(c, 15, "birds://draft?id=" + d))
                .build();
        }
        String id = Uri.encode(obsId);
        return builder(c, title, text, text, chip, since)
            .setDeleteIntent(reshow(c, what))
            .setContentIntent(link(c, 11, "birds://observation?id=" + id))
            .addAction(0, "הוספה בקול", link(c, 12, "birds://voice"))
            .addAction(0, "הקלטת מסלול", link(c, 13, "birds://track?id=" + id))
            .addAction(0, "סגירת התצפית", link(c, 14, "birds://close?id=" + id))
            .build();
    }
}
