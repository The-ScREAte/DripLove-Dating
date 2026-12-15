package com.driplove.dating;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import androidx.core.content.ContextCompat;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.Rect;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Map;

public class CustomFirebaseMessagingService extends FirebaseMessagingService {

    private static final String TAG = "FCM Service";
    
    @Override
    public void onMessageReceived(RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);
        
        // Get notification data
        Map<String, String> data = remoteMessage.getData();
        RemoteMessage.Notification notification = remoteMessage.getNotification();
        
        // Determine channel and priority
        String channelId = "driplove_notifications";
        String title = "DripLove";
        String body = "";
        
        if (notification != null) {
            title = notification.getTitle() != null ? notification.getTitle() : title;
            body = notification.getBody() != null ? notification.getBody() : body;
        } else if (data.containsKey("title")) {
            title = data.get("title");
            body = data.containsKey("body") ? data.get("body") : "";
        }
        
        // Determine notification type and channel
        String notificationType = data.get("type");
        if (notificationType != null) {
            switch (notificationType) {
                case "message":
                case "new_message":
                    channelId = "driplove_messages";
                    break;
                case "match":
                case "new_match":
                    channelId = "driplove_matches";
                    break;
                case "like":
                case "new_like":
                    channelId = "driplove_likes";
                    break;
                default:
                    channelId = "driplove_general";
                    break;
            }
        }
        
        // A push that names one of the eight channels itself (the server sets android.notification.channel_id) uses it, as it
        // does when the app is closed and Android shows the push without us.
        if (notification != null) {
            String named = notification.getChannelId();
            if (DripLoveNotificationChannels.isKnown(named)) {
                DripLoveNotificationChannels.ensureAll(this);
                channelId = named;
            }
        }

        // Send notification
        sendNotification(title, body, channelId, data);
    }
    
    private void sendNotification(String title, String messageBody, String channelId, Map<String, String> data) {
        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
        
        // Add data to intent
        if (data != null) {
            for (Map.Entry<String, String> entry : data.entrySet()) {
                intent.putExtra(entry.getKey(), entry.getValue());
            }
        }
        
        // Unique request code per notification: with a shared request code of
        // 0 Android reused ONE PendingIntent for every push, so every
        // notification in the shade carried the extras of whichever push was
        // sent first - taps landed on the wrong chat/profile.
        String intentKey = data != null ? data.get("notificationTag") : null;
        int requestCode = intentKey != null && !intentKey.isEmpty()
            ? intentKey.hashCode()
            : (int) System.currentTimeMillis();

        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        
        // Custom sound URI
        Uri soundUri = Uri.parse("android.resource://" + getPackageName() + "/raw/botificationsound");
        
        // Build notification
        NotificationCompat.Builder notificationBuilder = new NotificationCompat.Builder(this, channelId)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(ContextCompat.getColor(this, R.color.notification_icon_color))
                .setContentTitle(title)
                .setContentText(messageBody)
                .setAutoCancel(true)
                .setSound(soundUri)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setContentIntent(pendingIntent)
                .setVibrate(new long[]{0, 250, 250, 250})
                .setLights(Color.MAGENTA, 1000, 300)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setDefaults(0); // Don't use defaults, we set custom sound

        // For heads-up notifications (Android 5.0+)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            notificationBuilder.setCategory(NotificationCompat.CATEGORY_MESSAGE);
        }

        // setNumber() is the FCM/Android equivalent of iOS's aps.badge - some
        // launchers (Samsung, etc) badge the icon from this directly. The
        // edge function sends the real count (send-push-notification's
        // profiles.badge_count), same number iOS gets.
        String badgeCountStr = data != null ? data.get("badge_count") : null;
        if (badgeCountStr != null) {
            try {
                notificationBuilder.setNumber(Integer.parseInt(badgeCountStr));
            } catch (NumberFormatException ignored) {
                // Missing/malformed badge_count just means no setNumber() call - never worth dropping the notification over.
            }
        }

        NotificationManager notificationManager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);

        // Create notification channel for Android 8.0+
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = notificationManager.getNotificationChannel(channelId);
            if (channel == null) {
                // Create channel if it doesn't exist
                createNotificationChannel(notificationManager, channelId);
            }
        }

        // Each push gets its OWN entry in the shade and stays there until the
        // user taps it or clears it. This used to notify() with a stable
        // per-channel id, so every new message/like/match silently replaced
        // the previous one and the phone only ever showed one DripLove
        // notification. The unique tag comes from the server (notificationTag)
        // and related notifications share a group (threadKey) so one
        // conversation still bundles together.
        String tag = data != null ? data.get("notificationTag") : null;
        if (tag == null || tag.isEmpty()) {
            tag = channelId + "-" + System.currentTimeMillis() + "-" + Math.round(Math.random() * 100000);
        }
        String threadKey = data != null ? data.get("threadKey") : null;
        if (threadKey != null && !threadKey.isEmpty()) {
            notificationBuilder.setGroup(threadKey);
        }

        // Post immediately - Realtime already shows the message inside an
        // open conversation the moment it's inserted, over a plain
        // WebSocket. Waiting on a network round-trip here before the shade
        // notification even appears (the avatar download below used to run
        // BEFORE this notify(), blocking it for however long that fetch
        // took - up to 5s on a slow connection) was routinely losing that
        // race and made the notification look "late" compared to the
        // message already sitting in the conversation.
        int notificationId = tag.hashCode();
        notificationManager.notify(tag, notificationId, notificationBuilder.build());

        // Match/message notifications carry the other person's photo (see
        // send-push-notification edge function) - fetch it in the
        // background and silently upgrade the already-visible notification
        // in place once it's ready. A missing/failed image just leaves the
        // plain layout the notify() above already posted.
        String imageUrl = data != null ? data.get("imageUrl") : null;
        if (imageUrl != null && !imageUrl.isEmpty()) {
            final String finalTag = tag;
            final boolean avatarActive = data != null && "1".equals(data.get("avatarActive"));
            new Thread(() -> {
                Bitmap avatar = downloadAndRoundBitmap(imageUrl, avatarActive);
                if (avatar != null) {
                    notificationBuilder.setLargeIcon(avatar);
                    notificationManager.notify(finalTag, notificationId, notificationBuilder.build());
                }
            }, "driplove-notif-avatar").start();
        }
    }

    // Downloads the given image URL and crops it to a circle, matching how
    // every profile photo already displays elsewhere in the app. Returns
    // null (never throws) on any network/decode failure, so a bad URL just
    // means no avatar rather than a dropped notification.
    private Bitmap downloadAndRoundBitmap(String imageUrl, boolean active) {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(imageUrl);
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(5000);
            connection.setDoInput(true);
            connection.connect();

            // Read at most 6 MB, then decode a DOWNSAMPLED copy (never the full-size bitmap): a notification avatar
            // is shown at ~100 px, so a huge photo must not be able to exhaust memory in this background thread.
            byte[] bytes;
            try (InputStream input = connection.getInputStream()) {
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int total = 0;
                int n;
                while ((n = input.read(buf)) != -1) {
                    total += n;
                    if (total > 6 * 1024 * 1024) return null;
                    out.write(buf, 0, n);
                }
                bytes = out.toByteArray();
            }
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
            int sample = 1;
            while (Math.min(bounds.outWidth, bounds.outHeight) / (sample * 2) >= 256) sample *= 2;
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sample;
            Bitmap source = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);

            if (source == null) return null;

            int size = Math.min(source.getWidth(), source.getHeight());
            int x = (source.getWidth() - size) / 2;
            int y = (source.getHeight() - size) / 2;
            Bitmap squared = Bitmap.createBitmap(source, x, y, size, size);

            Bitmap rounded = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(rounded);
            Paint paint = new Paint();
            paint.setAntiAlias(true);
            canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint);
            paint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.SRC_IN));
            canvas.drawBitmap(squared, new Rect(0, 0, size, size), new Rect(0, 0, size, size), paint);

            decorateAvatar(rounded, size, active);
            return rounded;
        } catch (Throwable e) {
            // Throwable on purpose: an OutOfMemoryError here must mean "no avatar", never a dead process.
            android.util.Log.w(TAG, "Failed to download/round notification avatar: " + e.getMessage());
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    // Round photo + the DripLove logo small at the lower right (white ring) + a green dot at the top left while that
    // person is in the app right now. Drawn on top of the round photo, inside the same square bitmap. Never throws.
    private void decorateAvatar(Bitmap avatar, int size, boolean active) {
        try {
            Canvas canvas = new Canvas(avatar);
            Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
            float logoD = size * 0.34f;
            float ring = Math.max(2f, size * 0.025f);
            float lx = size * 0.97f - logoD;          // lower right, just inside the square
            float ly = size * 0.97f - logoD;
            paint.setColor(0xFFFFFFFF);
            canvas.drawCircle(lx + logoD / 2f, ly + logoD / 2f, logoD / 2f + ring, paint);
            Bitmap logo = BitmapFactory.decodeResource(getResources(), R.drawable.notif_logo);
            if (logo != null) {
                Bitmap scaled = Bitmap.createScaledBitmap(logo, Math.round(logoD), Math.round(logoD), true);
                canvas.drawBitmap(scaled, lx, ly, paint);
            }
            if (active) {
                float dotD = size * 0.22f;
                float cx = size * 0.03f + dotD / 2f + ring;    // top left
                float cy = size * 0.03f + dotD / 2f + ring;
                paint.setColor(0xFFFFFFFF);
                canvas.drawCircle(cx, cy, dotD / 2f + ring, paint);
                paint.setColor(0xFF22C55E);
                canvas.drawCircle(cx, cy, dotD / 2f, paint);
            }
        } catch (Exception e) {
            android.util.Log.w(TAG, "Failed to decorate notification avatar: " + e.getMessage());
        }
    }

    private void createNotificationChannel(NotificationManager manager, String channelId) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            CharSequence channelName = "DripLove Notifications";
            String channelDescription = "Notifications from DripLove";
            int importance = NotificationManager.IMPORTANCE_HIGH;
            
            switch (channelId) {
                case "driplove_messages":
                    channelName = "DripLove Messages";
                    channelDescription = "Notifications for new messages";
                    break;
                case "driplove_matches":
                    channelName = "DripLove Matches";
                    channelDescription = "Notifications for new matches";
                    break;
                case "driplove_likes":
                    channelName = "DripLove Likes";
                    channelDescription = "Notifications for new likes";
                    importance = NotificationManager.IMPORTANCE_DEFAULT;
                    break;
                case "driplove_general":
                    channelName = "DripLove";
                    channelDescription = "General notifications from DripLove";
                    importance = NotificationManager.IMPORTANCE_DEFAULT;
                    break;
            }
            
            NotificationChannel channel = new NotificationChannel(channelId, channelName, importance);
            channel.setDescription(channelDescription);
            channel.enableVibration(true);
            channel.setVibrationPattern(new long[]{0, 250, 250, 250});
            channel.enableLights(true);
            channel.setLightColor(Color.MAGENTA);
            channel.setShowBadge(true);
            
            // Set custom sound
            AudioAttributes audioAttributes = new AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .build();
            
            Uri soundUri = Uri.parse("android.resource://" + getPackageName() + "/raw/botificationsound");
            channel.setSound(soundUri, audioAttributes);
            
            manager.createNotificationChannel(channel);
        }
    }
    
    @Override
    public void onNewToken(String token) {
        super.onNewToken(token);
        android.util.Log.d(TAG, "🔥 FCM Token received: " + token.substring(0, 20) + "...");
        // Token refresh is handled by Capacitor plugin
    }
}
 