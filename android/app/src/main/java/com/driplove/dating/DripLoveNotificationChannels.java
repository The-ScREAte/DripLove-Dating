package com.driplove.dating;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;

/**
 * The eight notification channels members see under Settings > Apps > DripLove > Notifications. The server names one of them in
 * every push (android.notification.channel_id), so each id below is part of the push contract - do not rename them:
 *
 *   messages        New messages                       high
 *   matches         New matches                        high
 *   likes           Someone liked you                  high
 *   daily_picks     Drip Pick and daily suggestions    default
 *   streak          Streak reminders and rewards       default
 *   reminders       Replies and first-message nudges   default
 *   offers_news     Premium offers and news (opt-in)   low (silent, no pop-up)
 *   account_safety  Sign-ins, payments and safety      high
 *
 * Creating a channel is idempotent: one that already exists is left exactly as the member may have changed it (Android never lets
 * an app raise an existing channel's importance again). The older channels (driplove_notifications, driplove_messages,
 * driplove_matches, driplove_likes, driplove_general) are created and kept by MainActivity / CustomFirebaseMessagingService for
 * pushes that still name them.
 */
final class DripLoveNotificationChannels {

    static final String MESSAGES = "messages";
    static final String MATCHES = "matches";
    static final String LIKES = "likes";
    static final String DAILY_PICKS = "daily_picks";
    static final String STREAK = "streak";
    static final String REMINDERS = "reminders";
    static final String OFFERS_NEWS = "offers_news";
    static final String ACCOUNT_SAFETY = "account_safety";

    private DripLoveNotificationChannels() {}

    /** True when this is one of the eight channel ids above. */
    static boolean isKnown(String channelId) {
        if (channelId == null) return false;
        switch (channelId) {
            case MESSAGES:
            case MATCHES:
            case LIKES:
            case DAILY_PICKS:
            case STREAK:
            case REMINDERS:
            case OFFERS_NEWS:
            case ACCOUNT_SAFETY:
                return true;
            default:
                return false;
        }
    }

    static void ensureAll(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return; // channels exist from Android 8
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;

        Uri sound = Uri.parse("android.resource://" + context.getPackageName() + "/raw/botificationsound");
        AudioAttributes audio = new AudioAttributes.Builder()
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .build();

        create(manager, MESSAGES, "Messages", "New messages from your matches.", NotificationManager.IMPORTANCE_HIGH, sound, audio);
        create(manager, MATCHES, "Matches", "When you and someone else like each other.", NotificationManager.IMPORTANCE_HIGH, sound, audio);
        create(manager, LIKES, "Likes", "When someone likes you.", NotificationManager.IMPORTANCE_HIGH, sound, audio);
        create(manager, DAILY_PICKS, "Daily picks", "Your Drip Pick and people picked for you.", NotificationManager.IMPORTANCE_DEFAULT, null, null);
        create(manager, STREAK, "Streak", "A nudge to keep your daily streak, and your rewards.", NotificationManager.IMPORTANCE_DEFAULT, null, null);
        create(manager, REMINDERS, "Reminders", "Replies waiting for you and first-message nudges.", NotificationManager.IMPORTANCE_DEFAULT, null, null);
        create(manager, OFFERS_NEWS, "Offers and news", "Premium offers and DripLove news. Only if you switched them on in the app.", NotificationManager.IMPORTANCE_LOW, null, null);
        create(manager, ACCOUNT_SAFETY, "Account and safety", "New sign-ins, payments and safety alerts.", NotificationManager.IMPORTANCE_HIGH, sound, audio);
    }

    private static void create(NotificationManager manager, String id, CharSequence name, String description, int importance, Uri sound, AudioAttributes audio) {
        try {
            if (manager.getNotificationChannel(id) != null) return;
            NotificationChannel channel = new NotificationChannel(id, name, importance);
            channel.setDescription(description);
            channel.setShowBadge(importance >= NotificationManager.IMPORTANCE_DEFAULT);
            if (importance >= NotificationManager.IMPORTANCE_HIGH) {
                channel.enableVibration(true);
                channel.setVibrationPattern(new long[]{0, 250, 250, 250});
                channel.enableLights(true);
            }
            if (importance <= NotificationManager.IMPORTANCE_LOW) {
                // passive: no sound, no vibration, no pop-up
                channel.setSound(null, null);
                channel.enableVibration(false);
            } else if (sound != null) {
                channel.setSound(sound, audio);
            }
            manager.createNotificationChannel(channel);
        } catch (Exception ignored) {
            // a channel that cannot be created must never stop the app from starting
        }
    }
}
