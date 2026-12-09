package com.driplove.dating;

import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.view.View;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * DripHaptics (Android side) - the app's touch feedback.
 *
 * JS: src/lib/feel/haptics.ts (one play({ kind }) call; builds without this plugin fall back to navigator.vibrate).
 * iOS twin: DripHapticsPlugin in ios/App/App/DripBridgeViewController.swift. Registered in MainActivity.
 *
 * Uses View.performHapticFeedback, which is what Android's haptics guidance recommends for UI feedback: it picks the
 * device's own tuned effect and honours the person's system "touch feedback" setting. (Raw Vibrator one-shots, which the
 * stock Capacitor haptics plugin uses, are often too loud and ignore that setting.)
 *
 * kinds: select, arm, light, medium, heavy, success, warning, error.
 */
@CapacitorPlugin(name = "DripHaptics")
public class DripHapticsPlugin extends Plugin {

    @PluginMethod
    public void play(PluginCall call) {
        final String kind = call.getString("kind", "light");
        try {
            final View view = getBridge().getWebView();
            if (view != null) {
                // performHapticFeedback must run on the UI thread; plugin methods do not.
                view.post(new Runnable() {
                    @Override
                    public void run() {
                        perform(view, kind);
                    }
                });
            }
        } catch (Exception ignored) {
            // haptics are a nicety, never a reason for a call to fail
        }
        call.resolve();
    }

    private static void perform(View view, String kind) {
        try {
            view.performHapticFeedback(constantFor(kind));
        } catch (Exception ignored) {
        }
    }

    private static int constantFor(String kind) {
        final int sdk = Build.VERSION.SDK_INT;
        switch (kind) {
            case "select":
                return sdk >= 34 ? HapticFeedbackConstants.SEGMENT_TICK : HapticFeedbackConstants.CLOCK_TICK;
            case "arm":
                // the card just crossed the commit line
                return sdk >= 34 ? HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE : HapticFeedbackConstants.CLOCK_TICK;
            case "medium":
                return sdk >= 23 ? HapticFeedbackConstants.CONTEXT_CLICK : HapticFeedbackConstants.VIRTUAL_KEY;
            case "heavy":
            case "warning":
                return HapticFeedbackConstants.LONG_PRESS;
            case "success":
                return sdk >= 30 ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.CONTEXT_CLICK;
            case "error":
                return sdk >= 30 ? HapticFeedbackConstants.REJECT : HapticFeedbackConstants.LONG_PRESS;
            default: // "light"
                return HapticFeedbackConstants.KEYBOARD_TAP;
        }
    }
}
