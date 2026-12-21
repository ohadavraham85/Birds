package io.github.ohadavraham85.birds;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.speech.RecognizerIntent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;

/** The phone's own "speak now" window (Google voice typing), opened directly
 * — without the speech plugin's "is a recognition service available?" check,
 * which says no on some phones even though this window works. The window
 * handles the microphone itself, so the app needs no microphone permission
 * for it. Used by src/lib/voice-dictation.ts. */
@CapacitorPlugin(name = "VoicePopup")
public class VoicePopupPlugin extends Plugin {
    @PluginMethod
    public void listen(PluginCall call) {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.getString("language", "he-IL"));
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        String prompt = call.getString("prompt");
        if (prompt != null) intent.putExtra(RecognizerIntent.EXTRA_PROMPT, prompt);
        try {
            startActivityForResult(call, intent, "listenResult");
        } catch (ActivityNotFoundException e) {
            call.reject("no voice window", "NO_ACTIVITY");
        }
    }

    /** Is this page the floating voice window (VoiceFloatActivity)? */
    @PluginMethod
    public void floatInfo(PluginCall call) {
        JSObject o = new JSObject();
        o.put("floating", getActivity() instanceof VoiceFloatActivity);
        call.resolve(o);
    }

    @PluginMethod
    public void floatResize(PluginCall call) {
        int h = call.getInt("height", 330);
        if (getActivity() instanceof VoiceFloatActivity) {
            VoiceFloatActivity a = (VoiceFloatActivity) getActivity();
            a.runOnUiThread(() -> a.setContentHeight(h));
        }
        call.resolve();
    }

    @PluginMethod
    public void floatMove(PluginCall call) {
        int dx = call.getInt("dx", 0);
        int dy = call.getInt("dy", 0);
        if (getActivity() instanceof VoiceFloatActivity) {
            VoiceFloatActivity a = (VoiceFloatActivity) getActivity();
            a.runOnUiThread(() -> a.moveBy(dx, dy));
        }
        call.resolve();
    }

    /** Hides the floating window (kept alive, so it opens again instantly). */
    @PluginMethod
    public void floatClose(PluginCall call) {
        call.resolve();
        getActivity().runOnUiThread(() -> getActivity().moveTaskToBack(true));
    }

    /** Opens the full app at a birds:// link and hides the floating window. */
    @PluginMethod
    public void floatOpenApp(PluginCall call) {
        String link = call.getString("link", "birds://home");
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(link));
        i.setClass(getContext(), MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
        getActivity().runOnUiThread(() -> getActivity().moveTaskToBack(true));
    }

    @ActivityCallback
    private void listenResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject o = new JSObject();
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> matches = result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            o.put("text", matches != null && !matches.isEmpty() ? matches.get(0) : "");
        } else {
            o.put("text", "");
            o.put("canceled", true);
        }
        call.resolve(o);
    }
}
