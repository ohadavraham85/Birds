package io.github.ohadavraham85.birds.widgets;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Called by src/lib/widgets.ts: stores the ready-made snapshot (and the
 * "ציפור היום" picture, when it changed) and redraws every widget. */
@CapacitorPlugin(name = "BirdsWidgets")
public class BirdsWidgetsPlugin extends Plugin {
    @PluginMethod
    public void update(PluginCall call) {
        String snapshot = call.getString("snapshot");
        if (snapshot == null) {
            call.reject("missing snapshot");
            return;
        }
        try {
            // null = picture unchanged, "" = no picture any more
            WidgetStore.save(getContext(), snapshot, call.getString("birdImage"), call.getString("mapImage"));
            BaseWidget.refreshAll(getContext());
            call.resolve();
        } catch (Exception e) {
            call.reject("widgets update failed", e);
        }
    }
}
