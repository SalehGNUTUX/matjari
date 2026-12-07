package com.matjari.pos.hub;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * WsConn — WebSocket (RFC 6455) بلا مكتبات: جهة الخادم (المركز) وجهة العميل (عضو أندرويد).
 * جهة العميل تُستعمل بدل WebSocket في WebView لأن الصفحة https://localhost
 * والمركز ws://IP ⇒ قد يمنعه WebView كمحتوى مختلط.
 */
public final class WsConn extends Conn {
  private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  private final boolean client; // العميل يقنّع ما يرسله
  private final SecureRandom rnd;

  private WsConn(Socket s, InputStream in, OutputStream out, boolean client, Handler h) {
    super(in, out, s, s.getInetAddress() == null ? "" : s.getInetAddress().getHostAddress(),
        s.getInetAddress() != null && s.getInetAddress().isLoopbackAddress(), h);
    this.client = client;
    this.rnd = client ? new SecureRandom() : null;
  }

  // ─── HTTP ───
  /** طلب HTTP مقروء: السطر الأول والترويسات (بأحرف صغيرة) */
  public static final class Req {
    public String method = "", path = "/";
    public final Map<String, String> headers = new HashMap<>();
  }

  /** يقرأ ترويسات HTTP حتى سطر فارغ (حتى 16KB) */
  public static Req readRequest(InputStream in) throws IOException {
    String head = readHead(in);
    String[] lines = head.split("\r\n");
    Req r = new Req();
    String[] first = lines[0].split(" ");
    if (first.length >= 2) { r.method = first[0]; r.path = first[1]; }
    for (int i = 1; i < lines.length; i++) {
      int c = lines[i].indexOf(':');
      if (c > 0) r.headers.put(lines[i].substring(0, c).trim().toLowerCase(Locale.ROOT), lines[i].substring(c + 1).trim());
    }
    return r;
  }

  private static String readHead(InputStream in) throws IOException {
    ByteArrayOutputStream b = new ByteArrayOutputStream();
    int state = 0;
    while (b.size() < 16384) {
      int c = read1(in);
      b.write(c);
      if ((state == 0 || state == 2) && c == '\r') state++;
      else if ((state == 1 || state == 3) && c == '\n') { state++; if (state == 4) return b.toString("ISO-8859-1"); }
      else state = c == '\r' ? 1 : 0;
    }
    throw new IOException("head too large");
  }

  public static boolean isUpgrade(Req r) {
    String u = r.headers.get("upgrade");
    return u != null && u.equalsIgnoreCase("websocket") && r.headers.containsKey("sec-websocket-key");
  }

  static String acceptKey(String key) {
    try {
      MessageDigest md = MessageDigest.getInstance("SHA-1");
      return B64.encode(md.digest((key + GUID).getBytes("ISO-8859-1")));
    } catch (Exception e) { throw new RuntimeException(e); }
  }

  /** جهة الخادم: يكمل المصافحة ويبدأ الاتصال */
  public static WsConn accept(Socket s, InputStream in, OutputStream out, Req r, Handler h) throws IOException {
    String resp = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        + "Sec-WebSocket-Accept: " + acceptKey(r.headers.get("sec-websocket-key")) + "\r\n\r\n";
    out.write(resp.getBytes("ISO-8859-1"));
    out.flush();
    WsConn c = new WsConn(s, in, out, false, h);
    return c;
  }

  /** جهة العميل: اتصال بـ host:port (بمهلة) ثم المصافحة */
  public static WsConn connect(String host, int port, int timeoutMs, Handler h) throws IOException {
    Socket s = new Socket();
    try {
      s.connect(new InetSocketAddress(host, port), timeoutMs);
      s.setTcpNoDelay(true);
      s.setSoTimeout(timeoutMs);
      InputStream in = new BufferedInputStream(s.getInputStream(), 65536);
      OutputStream out = new BufferedOutputStream(s.getOutputStream(), 65536);
      byte[] k = new byte[16];
      new SecureRandom().nextBytes(k);
      String key = B64.encode(k);
      String req = "GET / HTTP/1.1\r\nHost: " + host + ":" + port + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
          + "Sec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\n\r\n";
      out.write(req.getBytes("ISO-8859-1"));
      out.flush();
      String head = readHead(in);
      if (!head.startsWith("HTTP/1.1 101") || !head.contains(acceptKey(key))) throw new IOException("handshake");
      s.setSoTimeout(0);
      return new WsConn(s, in, out, true, h);
    } catch (IOException e) {
      try { s.close(); } catch (IOException ignored) {}
      throw e;
    }
  }

  // ─── الإطارات ───
  @Override protected void readLoop() throws IOException {
    ByteArrayOutputStream frag = null;
    int fragOp = 0;
    while (true) {
      int b0 = read1(in), b1 = read1(in);
      boolean fin = (b0 & 0x80) != 0;
      int op = b0 & 0x0f;
      boolean masked = (b1 & 0x80) != 0;
      long len = b1 & 0x7f;
      if (len == 126) len = (read1(in) << 8) | read1(in);
      else if (len == 127) { len = 0; for (int i = 0; i < 8; i++) len = (len << 8) | read1(in); }
      if (len > MAX_MSG || len < 0) throw new IOException("too big");
      byte[] mask = null;
      if (masked) { mask = new byte[4]; readFully(in, mask); }
      byte[] p = new byte[(int) len];
      readFully(in, p);
      if (mask != null) for (int i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
      lastSeen = System.currentTimeMillis();
      switch (op) {
        case OP_PING: pong(p); break;
        case OP_PONG: break;
        case OP_CLOSE: return;
        case 0: // تكملة
          if (frag == null) throw new IOException("bad continuation");
          frag.write(p);
          if (frag.size() > MAX_MSG) throw new IOException("too big");
          if (fin) { byte[] all = frag.toByteArray(); frag = null; deliver(fragOp, all); }
          break;
        case OP_TEXT:
        case OP_BIN:
          if (fin) deliver(op, p);
          else { frag = new ByteArrayOutputStream(); frag.write(p); fragOp = op; }
          break;
        default:
          throw new IOException("bad opcode");
      }
    }
  }

  @Override protected void writeFrame(int op, byte[] p) throws IOException {
    int n = p.length;
    out.write(0x80 | op);
    int m = client ? 0x80 : 0;
    if (n < 126) out.write(m | n);
    else if (n < 65536) { out.write(m | 126); out.write(n >>> 8); out.write(n & 255); }
    else { out.write(m | 127); for (int i = 7; i >= 0; i--) out.write(i >= 4 ? 0 : (n >>> (8 * i)) & 255); }
    if (client) {
      byte[] k = new byte[4];
      rnd.nextBytes(k);
      out.write(k);
      byte[] x = new byte[n];
      for (int i = 0; i < n; i++) x[i] = (byte) (p[i] ^ k[i & 3]);
      out.write(x);
    } else out.write(p);
  }

  /** Base64 بسيط (java.util.Base64 غير متاح قبل أندرويد 8) */
  public static final class B64 {
    private static final char[] A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray();
    private static final int[] D = new int[128];
    static { java.util.Arrays.fill(D, -1); for (int i = 0; i < A.length; i++) D[A[i]] = i; }

    public static String encode(byte[] b) {
      StringBuilder s = new StringBuilder((b.length + 2) / 3 * 4);
      for (int i = 0; i < b.length; i += 3) {
        int v = (b[i] & 255) << 16 | (i + 1 < b.length ? (b[i + 1] & 255) << 8 : 0) | (i + 2 < b.length ? b[i + 2] & 255 : 0);
        s.append(A[v >>> 18 & 63]).append(A[v >>> 12 & 63]);
        s.append(i + 1 < b.length ? A[v >>> 6 & 63] : '=');
        s.append(i + 2 < b.length ? A[v & 63] : '=');
      }
      return s.toString();
    }

    public static byte[] decode(String s) {
      ByteArrayOutputStream o = new ByteArrayOutputStream(s.length() * 3 / 4);
      int v = 0, bits = 0;
      for (int i = 0; i < s.length(); i++) {
        char c = s.charAt(i);
        if (c == '=') break;
        if (c >= 128 || D[c] < 0) continue;
        v = (v << 6) | D[c];
        bits += 6;
        if (bits >= 8) { bits -= 8; o.write((v >>> bits) & 255); }
      }
      return o.toByteArray();
    }
  }
}
