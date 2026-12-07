package com.matjari.pos.hub;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * HubServer — خادم المركز على أندرويد (مكافئ sync-relay.js):
 *   • WebSocket للمرحّل + GET /matjari-hub (CORS مفتوح) + ملفات التطبيق لمتصفحات الشبكة
 *   • نداء UDP كل 3 ثوانٍ على المنفذ 47801
 *   • يقبل اتصالات بلوتوث جاهزة (attach) في نفس الغرف
 */
public final class HubServer {
  public static final int DEFAULT_PORT = 47800;
  public static final int BEACON_PORT = 47801;

  /** مصدر ملفات التطبيق (أصول APK) — null ⇒ غير موجود */
  public interface Static { byte[] get(String path); }

  private final int port;
  private final Static statics;
  private final Relay.Log log;
  private final Relay relay;
  private ServerSocket server;
  private DatagramSocket beacon;
  private ScheduledExecutorService timer;
  private volatile boolean running;
  private volatile boolean bt;
  private int beaconPort = BEACON_PORT;
  private final Conn.Handler handler;

  public HubServer(int port, String name, Static statics, Relay.Log log) {
    this.port = port;
    this.statics = statics;
    this.log = log != null ? log : m -> {};
    this.relay = new Relay(name, this.log);
    this.handler = new Conn.Handler() {
      @Override public void onText(Conn c, String s) { relay.onText(c, s); }
      @Override public void onBinary(Conn c, byte[] b) { relay.onBinary(c, b); }
      @Override public void onClose(Conn c) { relay.onClose(c); }
    };
  }

  public Relay relay() { return relay; }
  public int port() { return server == null ? port : server.getLocalPort(); }
  public boolean isRunning() { return running; }
  public void setBt(boolean on) { bt = on; relay.setInfoMeta(port(), on); }
  public void setBeaconPort(int p) { beaconPort = p; }

  public synchronized int start(boolean withBeacon) throws IOException {
    if (running) return port();
    ServerSocket s = new ServerSocket();
    s.setReuseAddress(true);
    s.bind(new InetSocketAddress(port));
    server = s;
    running = true;
    Thread acc = new Thread(this::acceptLoop, "matjari-hub-accept");
    acc.setDaemon(true);
    acc.start();
    timer = Executors.newSingleThreadScheduledExecutor(r -> { Thread t = new Thread(r, "matjari-hub-timer"); t.setDaemon(true); return t; });
    timer.scheduleAtFixedRate(this::heartbeat, 15, 15, TimeUnit.SECONDS);
    if (withBeacon) {
      try {
        beacon = new DatagramSocket();
        beacon.setBroadcast(true);
        timer.scheduleAtFixedRate(this::sendBeacon, 0, 3, TimeUnit.SECONDS);
      } catch (IOException e) { beacon = null; }
    }
    relay.setInfoMeta(port(), bt);
    log.log("relay listening on " + port());
    return port();
  }

  public synchronized void stop() {
    running = false;
    try { if (server != null) server.close(); } catch (IOException ignored) {}
    if (timer != null) timer.shutdownNow();
    if (beacon != null) beacon.close();
    beacon = null;
    for (Relay.Peer p : relay.all()) p.close();
  }

  /** اتصال جاهز من طريق آخر (بلوتوث) */
  public void attach(Conn c) {
    c.setHandler(handler);
    relay.add(c);
    c.start();
  }

  private void heartbeat() {
    long now = System.currentTimeMillis();
    for (Relay.Peer p : relay.all()) {
      if (!(p instanceof Conn)) continue;
      Conn c = (Conn) p;
      if (now - c.lastSeen > 40000) c.close(); else c.ping();
    }
  }

  private void sendBeacon() {
    try {
      byte[] msg = relay.hubInfo(port(), bt).getBytes("UTF-8");
      for (InetAddress a : broadcastAddresses()) {
        try { beacon.send(new DatagramPacket(msg, msg.length, a, beaconPort)); } catch (IOException ignored) {}
      }
    } catch (Throwable ignored) {}
  }

  private void acceptLoop() {
    while (running) {
      try {
        Socket s = server.accept();
        Thread t = new Thread(() -> serve(s), "matjari-hub-conn");
        t.setDaemon(true);
        t.start();
      } catch (IOException e) {
        if (!running) return;
      }
    }
  }

  private void serve(Socket s) {
    try {
      s.setTcpNoDelay(true);
      s.setSoTimeout(10000);
      InputStream in = new BufferedInputStream(s.getInputStream(), 65536);
      OutputStream out = new BufferedOutputStream(s.getOutputStream(), 65536);
      WsConn.Req r = WsConn.readRequest(in);
      if (WsConn.isUpgrade(r)) {
        s.setSoTimeout(0);
        WsConn c = WsConn.accept(s, in, out, r, handler);
        relay.add(c);
        c.start();
        return;
      }
      String path = r.path.split("\\?")[0];
      if (path.equals("/matjari-hub")) {
        respond(out, 200, "application/json", relay.hubInfo(port(), bt).getBytes("UTF-8"), true);
      } else {
        serveStatic(out, path);
      }
      s.close();
    } catch (Throwable e) {
      try { s.close(); } catch (IOException ignored) {}
    }
  }

  private static void respond(OutputStream out, int code, String type, byte[] body, boolean api) throws IOException {
    String head = "HTTP/1.1 " + code + (code == 200 ? " OK" : code == 404 ? " Not Found" : " Forbidden") + "\r\n"
        + "Content-Type: " + type + "\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n"
        + (api ? "Access-Control-Allow-Origin: *\r\nCache-Control: no-store\r\n" : "Cache-Control: no-cache\r\n")
        + "\r\n";
    out.write(head.getBytes("ISO-8859-1"));
    out.write(body);
    out.flush();
  }

  private static final Map<String, String> MIME = new HashMap<>();
  static {
    MIME.put("html", "text/html; charset=utf-8"); MIME.put("js", "text/javascript"); MIME.put("mjs", "text/javascript");
    MIME.put("css", "text/css"); MIME.put("json", "application/json"); MIME.put("png", "image/png");
    MIME.put("jpg", "image/jpeg"); MIME.put("svg", "image/svg+xml"); MIME.put("ico", "image/x-icon");
    MIME.put("woff", "font/woff"); MIME.put("woff2", "font/woff2"); MIME.put("ttf", "font/ttf");
    MIME.put("webmanifest", "application/manifest+json"); MIME.put("wasm", "application/wasm");
  }

  private void serveStatic(OutputStream out, String rawPath) throws IOException {
    if (statics == null) { respond(out, 200, "text/plain; charset=utf-8", "Matjari sync relay".getBytes("UTF-8"), false); return; }
    String p = URLDecoder.decode(rawPath, "UTF-8");
    if (p.contains("..")) { respond(out, 403, "text/plain", new byte[0], false); return; }
    if (p.endsWith("/")) p += "index.html";
    byte[] data = statics.get(p.replaceFirst("^/+", ""));
    if (data == null) { p = "index.html"; data = statics.get(p); }
    if (data == null) { respond(out, 404, "text/plain", new byte[0], false); return; }
    int dot = p.lastIndexOf('.');
    String ext = dot >= 0 ? p.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
    String type = MIME.get(ext);
    respond(out, 200, type != null ? type : "application/octet-stream", data, false);
  }

  // ─── عناوين الشبكة ───
  public static List<String> lanAddresses() {
    List<String> out = new ArrayList<>();
    try {
      for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
        if (!ni.isUp() || ni.isLoopback()) continue;
        for (InetAddress a : Collections.list(ni.getInetAddresses())) {
          if (a instanceof Inet4Address && !a.isLoopbackAddress()) out.add(a.getHostAddress());
        }
      }
    } catch (Throwable ignored) {}
    Collections.sort(out, (x, y) -> rank(x) - rank(y));
    return out;
  }

  private static int rank(String ip) {
    return ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : ip.startsWith("172.") ? 2 : 3;
  }

  static Set<InetAddress> broadcastAddresses() {
    Set<InetAddress> out = new LinkedHashSet<>();
    try { out.add(InetAddress.getByName("255.255.255.255")); } catch (IOException ignored) {}
    try {
      for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
        if (!ni.isUp() || ni.isLoopback()) continue;
        for (InterfaceAddress ia : ni.getInterfaceAddresses()) if (ia.getBroadcast() != null) out.add(ia.getBroadcast());
      }
    } catch (Throwable ignored) {}
    return out;
  }
}
