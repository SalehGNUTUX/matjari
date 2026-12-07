package com.matjari.pos.hub;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Discovery — البحث عن المراكز من أندرويد دون المرور بـ WebView
 * (الصفحة https لا تستطيع fetch إلى http://IP).
 *   • listen: نداءات UDP على 47801
 *   • probe : GET http://host/matjari-hub
 *   • scan  : فحص /24 كاملة بالتوازي
 */
public final class Discovery {
  private Discovery() {}

  public interface Found { void found(String host, String json); }
  public interface Progress { void progress(int done, int total); }

  /** نداءات UDP لمدة ms ⇒ host:port → JSON */
  public static Map<String, String> listen(int ms, int beaconPort) {
    Map<String, String> out = new LinkedHashMap<>();
    DatagramSocket s = null;
    try {
      s = new DatagramSocket(null);
      s.setReuseAddress(true);
      s.setBroadcast(true);
      s.bind(new InetSocketAddress(beaconPort));
      long end = System.currentTimeMillis() + ms;
      byte[] buf = new byte[8192];
      while (true) {
        long left = end - System.currentTimeMillis();
        if (left <= 0) break;
        s.setSoTimeout((int) left);
        DatagramPacket p = new DatagramPacket(buf, buf.length);
        try { s.receive(p); } catch (SocketTimeoutException e) { break; }
        String json = new String(p.getData(), 0, p.getLength(), "UTF-8");
        Map<String, Object> m = MiniJson.parse(json);
        if (m == null || !"matjari-hub".equals(MiniJson.str(m, "app"))) continue;
        double port = MiniJson.num(m, "port");
        if (Double.isNaN(port)) continue;
        out.put(p.getAddress().getHostAddress() + ":" + (int) port, json);
      }
    } catch (IOException ignored) {
    } finally { if (s != null) s.close(); }
    return out;
  }

  /** null إن لم يكن مركز متجري */
  public static String probe(String hostPort, int timeoutMs) {
    int c = hostPort.lastIndexOf(':');
    if (c < 0) return null;
    String host = hostPort.substring(0, c);
    int port;
    try { port = Integer.parseInt(hostPort.substring(c + 1)); } catch (NumberFormatException e) { return null; }
    try (Socket s = new Socket()) {
      s.connect(new InetSocketAddress(host, port), timeoutMs);
      s.setSoTimeout(timeoutMs);
      OutputStream o = s.getOutputStream();
      o.write(("GET /matjari-hub HTTP/1.1\r\nHost: " + hostPort + "\r\nConnection: close\r\n\r\n").getBytes("ISO-8859-1"));
      o.flush();
      InputStream in = s.getInputStream();
      ByteArrayOutputStream b = new ByteArrayOutputStream();
      byte[] buf = new byte[4096];
      int n;
      while ((n = in.read(buf)) > 0) { b.write(buf, 0, n); if (b.size() > 65536) break; }
      String r = b.toString("UTF-8");
      int body = r.indexOf("\r\n\r\n");
      if (!r.startsWith("HTTP/1.1 200") || body < 0) return null;
      String json = r.substring(body + 4).trim();
      Map<String, Object> m = MiniJson.parse(json);
      return m != null && "matjari-hub".equals(MiniJson.str(m, "app")) ? json : null;
    } catch (IOException e) {
      return null;
    }
  }

  /** فحص الشبكات (أول 3 أجزاء: 192.168.1) بالتوازي */
  public static void scan(List<String> nets, int port, int timeoutMs, int threads, Found onFound, Progress onProgress, AtomicBoolean stop) {
    List<String> targets = new ArrayList<>();
    for (String n : nets) for (int i = 1; i < 255; i++) targets.add(n + "." + i + ":" + port);
    ExecutorService ex = Executors.newFixedThreadPool(threads);
    AtomicInteger done = new AtomicInteger();
    for (String t : targets) {
      ex.execute(() -> {
        if (stop.get()) return;
        String j = probe(t, timeoutMs);
        if (j != null && !stop.get()) onFound.found(t, j);
        int d = done.incrementAndGet();
        if (onProgress != null && d % 16 == 0) onProgress.progress(d, targets.size());
      });
    }
    ex.shutdown();
    try { ex.awaitTermination(10, TimeUnit.MINUTES); } catch (InterruptedException ignored) {}
    if (onProgress != null) onProgress.progress(targets.size(), targets.size());
  }
}
