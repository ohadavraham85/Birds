package io.github.ohadavraham85.birds.tracker;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.hardware.TriggerEvent;
import android.hardware.TriggerEventListener;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import io.github.ohadavraham85.birds.R;
import java.io.File;
import java.io.FileWriter;
import java.io.IOException;
import java.util.Locale;

/** Records the GPS route of an ongoing observation, also with the screen off
 * and the app closed (a foreground service, with its notification).
 *
 * Battery: while you move it takes a fix every few seconds; once the phone's
 * motion sensor (accelerometer) and the GPS both say you've stood still for a
 * while, it drops to a rare, coarse fix and waits for the motion sensor to
 * wake it again — the stop then shows on the route as a pause in place.
 *
 * Points go to a file as they come (lat,lng,time per line), so nothing is
 * lost if the app is closed; the app picks them up through BirdsTrackerPlugin. */
public class TrackerService extends Service implements LocationListener, SensorEventListener {
    static final String ACTION_START = "start";
    static final String ACTION_STOP = "stop";
    /** "עצירת המסלול" in the notification: the observation itself stays open. */
    static final String ACTION_STOP_ROUTE = "stop-route";
    static final String ACTION_UPDATE = "update";
    static final String PREFS = "birds_tracker";
    static final String FILE = "track_points.csv";
    static final int NOTIFICATION_ID = 4242;

    /** Fix interval / distance while walking. */
    private static final long MOVING_INTERVAL_MS = 3000;
    private static final float MOVING_MIN_METERS = 3f;
    /** While standing still: a rare fix, mostly to catch moving off in a car. */
    private static final long STILL_INTERVAL_MS = 120000;
    private static final float STILL_MIN_METERS = 25f;
    /** No motion and no displacement for this long → standing still. */
    private static final long STILL_AFTER_MS = 90000;
    /** Points closer in time than this are skipped. */
    private static final long MIN_POINT_GAP_MS = 2000;
    /** Accelerometer deviation from gravity (m/s²) that counts as movement. */
    private static final float MOTION_THRESHOLD = 1.3f;

    private LocationManager locationManager;
    private SensorManager sensorManager;
    private Sensor accelerometer;
    private Sensor significantMotion;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private boolean running;
    private boolean moving = true;
    private long lastMotionAt;
    private long lastDisplacementAt;
    private long lastNotifyAt;
    private int motionHits;
    private Location anchor; // last point the displacement is measured from
    private Location lastSaved;

    private final TriggerEventListener motionTrigger = new TriggerEventListener() {
        @Override
        public void onTrigger(TriggerEvent event) {
            onMotion();
        }
    };

    private final Runnable stillCheck = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            long now = System.currentTimeMillis();
            if (moving && now - lastMotionAt > STILL_AFTER_MS && now - lastDisplacementAt > STILL_AFTER_MS) {
                moving = false;
                requestLocations();
                armSignificantMotion();
                notifyNow();
            }
            handler.postDelayed(this, 30000);
        }
    };

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static File pointsFile(Context c) {
        return new File(c.getFilesDir(), FILE);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        locationManager = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            significantMotion = sensorManager.getDefaultSensor(Sensor.TYPE_SIGNIFICANT_MOTION);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        SharedPreferences p = prefs(this);
        if (ACTION_STOP.equals(action) || ACTION_STOP_ROUTE.equals(action)) {
            p.edit().putBoolean("running", false).putLong("endedAt", System.currentTimeMillis()).apply();
            shutdown();
            String obsId = p.getString("obsId", "");
            if (ACTION_STOP_ROUTE.equals(action) && !obsId.startsWith("__")) {
                // keep showing the (still open) observation, now without a route
                String detail = p.getString("detail", "");
                LiveNotification.showActive(this, obsId, p.getString("title", "תצפית פעילה"),
                    detail + (detail.isEmpty() ? "" : "\n") + "המסלול נעצר (" + fmtDistance(p.getFloat("distance", 0f)) + ") ויישמר בתצפית",
                    "תצפית", p.getLong("startedAt", System.currentTimeMillis()));
            }
            return START_NOT_STICKY;
        }
        if (ACTION_START.equals(action)) {
            String obsId = intent.getStringExtra("obsId");
            if (obsId == null) obsId = "";
            if (!obsId.equals(p.getString("obsId", null))) {
                // a different observation — start its route from scratch
                //noinspection ResultOfMethodCallIgnored
                pointsFile(this).delete();
                p.edit().putLong("startedAt", System.currentTimeMillis()).putFloat("distance", 0f).putInt("count", 0).apply();
                lastSaved = null;
                anchor = null;
            }
            p.edit()
                .remove("lastError")
                .putBoolean("running", true)
                .putString("obsId", obsId)
                .putString("title", intent.getStringExtra("title"))
                .putString("detail", intent.getStringExtra("detail"))
                .apply();
        } else if (ACTION_UPDATE.equals(action)) {
            if (intent.hasExtra("title")) p.edit().putString("title", intent.getStringExtra("title")).apply();
            if (intent.hasExtra("detail")) p.edit().putString("detail", intent.getStringExtra("detail")).apply();
        } else if (!p.getBoolean("running", false)) {
            // restarted by the system after the recording was already stopped
            stopSelf();
            return START_NOT_STICKY;
        }

        startInForeground();
        if (!running) begin();
        else notifyNow();
        return START_STICKY;
    }

    private void startInForeground() {
        LiveNotification.ensureChannel(this);
        int type = Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : 0;
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(), type);
        } catch (Exception e) {
            // e.g. the location permission was taken away — nothing to record
            prefs(this).edit().putBoolean("running", false).putString("lastError", e.getClass().getSimpleName() + ": " + e.getMessage()).apply();
            stopSelf();
        }
    }

    private void begin() {
        running = true;
        moving = true;
        long now = System.currentTimeMillis();
        lastMotionAt = now;
        lastDisplacementAt = now;
        requestLocations();
        if (sensorManager != null && accelerometer != null) {
            // batched up to 5 s — cheap, and plenty to tell walking from standing
            sensorManager.registerListener(this, accelerometer, SensorManager.SENSOR_DELAY_NORMAL, 5_000_000);
        }
        handler.removeCallbacks(stillCheck);
        handler.postDelayed(stillCheck, 30000);
    }

    @SuppressLint("MissingPermission")
    private void requestLocations() {
        if (locationManager == null) return;
        try {
            locationManager.removeUpdates(this);
            long interval = moving ? MOVING_INTERVAL_MS : STILL_INTERVAL_MS;
            float meters = moving ? MOVING_MIN_METERS : STILL_MIN_METERS;
            boolean gps = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER);
            if (gps) locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, interval, meters, this, Looper.getMainLooper());
            if (!gps || !moving) {
                if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                    locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, interval, meters, this, Looper.getMainLooper());
                }
            }
        } catch (SecurityException e) {
            prefs(this).edit().putBoolean("running", false).apply();
            shutdown();
        }
    }

    private void armSignificantMotion() {
        if (sensorManager != null && significantMotion != null) {
            sensorManager.requestTriggerSensor(motionTrigger, significantMotion);
        }
    }

    private void onMotion() {
        lastMotionAt = System.currentTimeMillis();
        if (running && !moving) {
            moving = true;
            requestLocations();
            notifyNow();
        }
    }

    @Override
    public void onSensorChanged(SensorEvent e) {
        float x = e.values[0], y = e.values[1], z = e.values[2];
        double dev = Math.abs(Math.sqrt(x * x + y * y + z * z) - SensorManager.GRAVITY_EARTH);
        if (dev > MOTION_THRESHOLD) {
            // a few jolts in a row = walking, not a single bump of the phone
            if (++motionHits >= 3) {
                motionHits = 0;
                onMotion();
            }
        } else if (motionHits > 0) {
            motionHits--;
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    @Override
    public void onLocationChanged(Location loc) {
        if (!running) return;
        if (loc.hasAccuracy() && loc.getAccuracy() > 60 && lastSaved != null) return; // too rough to draw
        long now = System.currentTimeMillis();
        if (anchor == null || anchor.distanceTo(loc) > Math.max(12f, loc.hasAccuracy() ? loc.getAccuracy() : 12f)) {
            anchor = loc;
            lastDisplacementAt = now;
            if (!moving) onMotion();
        }
        if (lastSaved != null && now - lastSaved.getTime() < MIN_POINT_GAP_MS) return;
        SharedPreferences p = prefs(this);
        float distance = p.getFloat("distance", 0f) + (lastSaved != null ? lastSaved.distanceTo(loc) : 0f);
        try (FileWriter w = new FileWriter(pointsFile(this), true)) {
            w.write(String.format(Locale.US, "%.6f,%.6f,%d\n", loc.getLatitude(), loc.getLongitude(), now));
        } catch (IOException ignored) {
            return;
        }
        Location saved = new Location(loc);
        saved.setTime(now);
        lastSaved = saved;
        p.edit().putFloat("distance", distance).putInt("count", p.getInt("count", 0) + 1).apply();
        if (now - lastNotifyAt > 15000) notifyNow();
    }

    @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
    @Override public void onProviderEnabled(String provider) { if (running) requestLocations(); }
    @Override public void onProviderDisabled(String provider) {}

    private void notifyNow() {
        lastNotifyAt = System.currentTimeMillis();
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && running) nm.notify(NOTIFICATION_ID, buildNotification());
    }

    static String fmtDistance(float meters) {
        return meters < 1000 ? Math.round(meters) + " מ'" : String.format(Locale.US, "%.1f ק\"מ", meters / 1000f);
    }

    private Notification buildNotification() {
        prefs(this).edit().putBoolean("moving", moving).apply();
        return notificationFor(this);
    }

    /** Also rebuilt by ReshowReceiver when the user swipes it away. */
    static Notification notificationFor(Context ctx) {
        SharedPreferences p = prefs(ctx);
        boolean moving = p.getBoolean("moving", true);
        String obsId = p.getString("obsId", "");
        String title = p.getString("title", null);
        String detail = p.getString("detail", null);
        float distance = p.getFloat("distance", 0f);
        String route = "מסלול " + fmtDistance(distance) + " · " + (moving ? "בתנועה" : "עומד במקום (חוסך סוללה)");
        String text = detail != null && !detail.isEmpty() ? detail + "\n" + route : route;
        // the form's own recording (and the Settings test) aren't an observation yet
        boolean special = obsId.startsWith("__");

        Intent stop = new Intent(ctx, TrackerService.class).setAction(ACTION_STOP_ROUTE);
        PendingIntent stopPi = PendingIntent.getService(ctx, 3, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = LiveNotification.builder(ctx,
                title != null && !title.isEmpty() ? title : "תצפית פעילה", route, text, fmtDistance(distance),
                p.getLong("startedAt", System.currentTimeMillis()))
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            // swiped away while still recording → put right back
            .setDeleteIntent(LiveNotification.reshow(ctx, "tracking"))
            .setContentIntent(special ? LiveNotification.openApp(ctx) : LiveNotification.link(ctx, 1, "birds://observation?id=" + Uri.encode(obsId)))
            .addAction(0, "הוספה בקול", LiveNotification.link(ctx, 2, "birds://voice"));
        // the form's recording: "סגירת התצפית" saves the observation in the form
        if (obsId.equals("__form__")) b.addAction(0, "סגירת התצפית", LiveNotification.link(ctx, 5, "birds://save-form"));
        if (!special) b.addAction(0, "עצירת המסלול", stopPi);
        if (!special) b.addAction(0, "סגירת התצפית", LiveNotification.link(ctx, 4, "birds://close?id=" + Uri.encode(obsId)));
        return b.build();
    }

    private void shutdown() {
        running = false;
        handler.removeCallbacks(stillCheck);
        if (locationManager != null) locationManager.removeUpdates(this);
        if (sensorManager != null) {
            sensorManager.unregisterListener(this);
            if (significantMotion != null) sensorManager.cancelTriggerSensor(motionTrigger, significantMotion);
        }
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (running) shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
