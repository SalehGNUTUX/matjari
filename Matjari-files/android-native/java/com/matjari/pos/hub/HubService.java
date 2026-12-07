package com.matjari.pos.hub;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;

/**
 * HubService — خدمة أمامية تُبقي المركز يعمل حين يكون التطبيق في الخلفية
 * (إشعار دائم «المركز يعمل» + قفل Wi-Fi). الخادم نفسه في HubRuntime.
 */
public class HubService extends Service {
  static final String CHANNEL = "matjari_hub";
  static final int NOTIF_ID = 47800;
  private WifiManager.WifiLock wifiLock;

  public static void start(Context ctx, String text) {
    Intent i = new Intent(ctx, HubService.class).putExtra("text", text);
    try {
      if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
    } catch (Throwable ignored) {} // منع البدء من الخلفية ⇒ المركز يعمل ما دام التطبيق مفتوحاً
  }

  public static void stop(Context ctx) {
    try { ctx.stopService(new Intent(ctx, HubService.class)); } catch (Throwable ignored) {}
  }

  @Override public int onStartCommand(Intent intent, int flags, int startId) {
    String text = intent != null && intent.getStringExtra("text") != null ? intent.getStringExtra("text") : "المركز يعمل";
    try {
      Notification n = build(text);
      if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
      else startForeground(NOTIF_ID, n);
    } catch (Throwable e) {
      stopSelf();
      return START_NOT_STICKY;
    }
    if (wifiLock == null) {
      try {
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        int mode = Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
        wifiLock = wm.createWifiLock(mode, "matjari:hub");
        wifiLock.acquire();
      } catch (Throwable ignored) {}
    }
    // لا نعيد التشغيل تلقائياً بعد قتل العملية: التطبيق يشغّل المركز عند فتحه
    return START_NOT_STICKY;
  }

  private Notification build(String text) {
    NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    Notification.Builder b;
    if (Build.VERSION.SDK_INT >= 26) {
      if (nm.getNotificationChannel(CHANNEL) == null) {
        NotificationChannel ch = new NotificationChannel(CHANNEL, "مركز المزامنة", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
      }
      b = new Notification.Builder(this, CHANNEL);
    } else {
      b = new Notification.Builder(this);
    }
    Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
    if (open != null) {
      int fl = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0;
      b.setContentIntent(PendingIntent.getActivity(this, 0, open, fl));
    }
    return b.setSmallIcon(getApplicationInfo().icon)
        .setContentTitle("متجري — مركز المزامنة")
        .setContentText(text)
        .setOngoing(true)
        .build();
  }

  @Override public void onDestroy() {
    try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Throwable ignored) {}
    wifiLock = null;
    super.onDestroy();
  }

  @Override public IBinder onBind(Intent intent) { return null; }
}
