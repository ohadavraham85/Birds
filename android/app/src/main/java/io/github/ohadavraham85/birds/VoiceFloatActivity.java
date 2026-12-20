package io.github.ohadavraham85.birds;

import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.Window;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;
import io.github.ohadavraham85.birds.nearby.NearbySitesPlugin;
import io.github.ohadavraham85.birds.tracker.BirdsTrackerPlugin;
import io.github.ohadavraham85.birds.widgets.BirdsWidgetsPlugin;

/** The voice assistant as a small floating window over the home screen —
 * opened by the widgets' and notifications' voice buttons without bringing
 * up the whole app. It runs the same web app (src/lib/voice-float.ts draws
 * only the assistant), in a window that the user can drag up and down and
 * close; touches outside it reach the home screen. Its own task, so closing
 * it doesn't bring the app forward. */
public class VoiceFloatActivity extends BridgeActivity {
    private static final int MARGIN_DP = 10;

    public static Intent intent(Context c) {
        Intent i = new Intent(c, VoiceFloatActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return i;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BirdsWidgetsPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        registerPlugin(VoicePopupPlugin.class);
        registerPlugin(BirdsTrackerPlugin.class);
        registerPlugin(NearbySitesPlugin.class);
        super.onCreate(savedInstanceState);
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL);
        w.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        w.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN);
        w.setGravity(Gravity.BOTTOM);
        WindowManager.LayoutParams lp = w.getAttributes();
        lp.width = screenWidth() - 2 * dp(MARGIN_DP);
        lp.height = dp(330);
        lp.y = dp(70);
        w.setAttributes(lp);
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().setBackgroundColor(Color.TRANSPARENT);
            // hidden until the page has drawn the assistant (first setContentHeight),
            // so the app's own screen never flashes in the little window
            bridge.getWebView().setVisibility(android.view.View.INVISIBLE);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        // shown again (from a widget) — the page starts listening again
        if (bridge != null) bridge.triggerWindowJSEvent("birds:float-shown");
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private int screenWidth() {
        DisplayMetrics m = getResources().getDisplayMetrics();
        return m.widthPixels;
    }

    private int screenHeight() {
        return getResources().getDisplayMetrics().heightPixels;
    }

    /** The window's height follows the card (CSS px = dp). */
    void setContentHeight(int cssPx) {
        Window w = getWindow();
        WindowManager.LayoutParams lp = w.getAttributes();
        lp.height = Math.min(dp(Math.max(cssPx, 120)), screenHeight() - dp(80));
        clampY(lp);
        w.setAttributes(lp);
        if (bridge != null && bridge.getWebView() != null) bridge.getWebView().setVisibility(android.view.View.VISIBLE);
    }

    /** Dragged by the card's handle: dy > 0 moves it down. */
    void moveBy(int cssDy) {
        Window w = getWindow();
        WindowManager.LayoutParams lp = w.getAttributes();
        lp.y -= dp(cssDy);
        clampY(lp);
        w.setAttributes(lp);
    }

    private void clampY(WindowManager.LayoutParams lp) {
        int max = Math.max(0, screenHeight() - lp.height - dp(40));
        lp.y = Math.max(dp(8), Math.min(lp.y, max));
    }
}
