package io.github.ohadavraham85.birds;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import io.github.ohadavraham85.birds.nearby.NearbySitesPlugin;
import io.github.ohadavraham85.birds.tracker.BirdsTrackerPlugin;
import io.github.ohadavraham85.birds.widgets.BirdsWidgetsPlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugin must be registered before the bridge starts.
        registerPlugin(BirdsWidgetsPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        registerPlugin(VoicePopupPlugin.class);
        registerPlugin(BirdsTrackerPlugin.class);
        registerPlugin(NearbySitesPlugin.class);
        setIntent(fromShare(getIntent()));
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(fromShare(intent));
    }

    /** Text shared to the app (a location from WhatsApp, Google Maps, Waze…)
     * arrives as birds://shared?text=… — like a widget's link — so the app's
     * link handling (src/lib/app-links.ts) takes it from there. */
    private static Intent fromShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return intent;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        if (text == null) return intent;
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        String all = (subject != null && !subject.isEmpty() ? subject + "\n" : "") + text;
        return new Intent(Intent.ACTION_VIEW, Uri.parse("birds://shared?text=" + Uri.encode(all)));
    }
}
