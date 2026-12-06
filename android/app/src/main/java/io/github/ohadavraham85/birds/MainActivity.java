package io.github.ohadavraham85.birds;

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
        super.onCreate(savedInstanceState);
    }
}
