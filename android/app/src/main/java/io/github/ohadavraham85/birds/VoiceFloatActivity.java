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
    private static final int MARGIN_DP = 8;
    private static final int WIDTH_DP = 290;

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
        // a small card, placed by x/y from the top-left so it can be dragged anywhere
        w.setGravity(Gravity.TOP | Gravity.LEFT);
        WindowManager.LayoutParams lp = w.getAttributes();
        lp.width = Math.min(dp(WIDTH_DP), screenWidth() - 2 * dp(MARGIN_DP));
        lp.height = dp(200);
        lp.x = (screenWidth() - lp.width) / 2;
        lp.y = Math.round(screenHeight() * 0.42f);
        w.setAttributes(lp);
        // nothing around the card may show: a see-through window, and the page
        // itself clipped to the card's rounded corners
        w.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(Color.TRANSPARENT));
        w.getDecorView().setBackgroundColor(Color.TRANSPARENT);
        if (bridge != null && bridge.getWebView() != null) {
            android.view.View web = bridge.getWebView();
            web.setBackgroundColor(Color.TRANSPARENT);
            for (android.view.ViewParent p = web.getParent(); p instanceof android.view.View; p = p.getParent()) {
                ((android.view.View) p).setBackgroundColor(Color.TRANSPARENT);
            }
            final float radius = dp(20);
            web.setOutlineProvider(new android.view.ViewOutlineProvider() {
                @Override
                public void getOutline(android.view.View view, android.graphics.Outline outline) {
                    outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), radius);
                }
            });
            web.setClipToOutline(true);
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
        lp.height = Math.min(dp(Math.max(cssPx, 100)), screenHeight() - dp(80));
        clamp(lp);
        w.setAttributes(lp);
        if (bridge != null && bridge.getWebView() != null) bridge.getWebView().setVisibility(android.view.View.VISIBLE);
    }

    /** Dragged by the card's handle, by (dx, dy) CSS px. */
    void moveBy(int cssDx, int cssDy) {
        Window w = getWindow();
        WindowManager.LayoutParams lp = w.getAttributes();
        lp.x += dp(cssDx);
        lp.y += dp(cssDy);
        clamp(lp);
        w.setAttributes(lp);
    }

    /** Keeps the card on the screen. */
    private void clamp(WindowManager.LayoutParams lp) {
        int maxX = Math.max(0, screenWidth() - lp.width);
        int maxY = Math.max(0, screenHeight() - lp.height - dp(24));
        lp.x = Math.max(0, Math.min(lp.x, maxX));
        lp.y = Math.max(dp(24), Math.min(lp.y, maxY));
    }
}
