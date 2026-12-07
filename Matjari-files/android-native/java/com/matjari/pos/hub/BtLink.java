package com.matjari.pos.hub;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;

import java.io.IOException;
import java.util.UUID;

/**
 * BtLink — المزامنة عبر البلوتوث (RFCOMM) بين هواتف أندرويد.
 *   • المركز يستمع بخدمة «Matjari Hub» (UUID ثابت) ويضم كل اتصال لنفس المرحّل.
 *   • العضو يتصل بعنوان المركز (bt:AA:BB:…) من الأجهزة المقترنة.
 * اتصال غير موثَّق (insecure) عمداً: لا نوافذ اقتران إضافية، والمحتوى مشفّر طرفياً أصلاً،
 * والانضمام نفسه يحتاج موافقة المدير.
 */
@SuppressLint("MissingPermission") // الصلاحيات تُفحص في MatjariHubPlugin قبل أي استدعاء
public final class BtLink {
  public static final UUID SERVICE = UUID.fromString("6f1e8a62-3c55-4b9e-9d1a-4d6174a7a201");
  static final String SDP_NAME = "Matjari Hub";

  private final BluetoothAdapter adapter;
  private final HubServer hub;
  private volatile BluetoothServerSocket server;
  private volatile boolean running;

  public BtLink(BluetoothAdapter adapter, HubServer hub) { this.adapter = adapter; this.hub = hub; }

  public boolean isRunning() { return running; }

  public synchronized void start() throws IOException {
    if (running) return;
    server = adapter.listenUsingInsecureRfcommWithServiceRecord(SDP_NAME, SERVICE);
    running = true;
    Thread t = new Thread(() -> {
      while (running) {
        BluetoothSocket s;
        try { s = server.accept(); } catch (IOException e) { break; }
        final BluetoothSocket sock = s;
        Thread h = new Thread(() -> {
          try {
            BluetoothDevice d = sock.getRemoteDevice();
            String name = d.getName();
            FramedConn c = new FramedConn(sock.getInputStream(), sock.getOutputStream(), sock,
                "bt:" + (name != null && !name.isEmpty() ? name : d.getAddress()), null);
            c.hello();
            hub.attach(c);
          } catch (Throwable e) {
            try { sock.close(); } catch (IOException ignored) {}
          }
        }, "matjari-bt-hello");
        h.setDaemon(true);
        h.start();
      }
      running = false;
    }, "matjari-bt-accept");
    t.setDaemon(true);
    t.start();
  }

  public synchronized void stop() {
    running = false;
    try { if (server != null) server.close(); } catch (IOException ignored) {}
    server = null;
  }

  /** عضو: اتصال بالمركز عبر البلوتوث (يحجب حتى الاتصال أو الفشل) */
  public static FramedConn connect(BluetoothAdapter adapter, String mac, Conn.Handler h) throws IOException {
    BluetoothDevice d = adapter.getRemoteDevice(mac);
    try { adapter.cancelDiscovery(); } catch (Throwable ignored) {}
    BluetoothSocket s = d.createInsecureRfcommSocketToServiceRecord(SERVICE);
    final boolean[] done = {false};
    Thread guard = new Thread(() -> { // جهاز لا يرد ⇒ لا ننتظر للأبد
      try { Thread.sleep(15000); } catch (InterruptedException ignored) {}
      synchronized (done) { if (!done[0]) try { s.close(); } catch (IOException ignored) {} }
    }, "matjari-bt-guard");
    guard.setDaemon(true);
    guard.start();
    try {
      s.connect();
      FramedConn c = new FramedConn(s.getInputStream(), s.getOutputStream(), s, "bt:" + mac, h);
      c.hello();
      synchronized (done) { done[0] = true; }
      guard.interrupt();
      return c;
    } catch (IOException e) {
      try { s.close(); } catch (IOException ignored) {}
      throw e;
    }
  }
}
