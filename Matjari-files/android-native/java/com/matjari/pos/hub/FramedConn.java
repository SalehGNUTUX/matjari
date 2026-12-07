package com.matjari.pos.hub;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * FramedConn — رسائل فوق مجرى بلوتوث (RFCOMM): [نوع 1 بايت][طول 4 بايت][المحتوى].
 * النوع: 1 نص، 2 ثنائي، 9 ping، 10 pong — نفس أرقام WebSocket.
 * المحتوى نفسه رسائل المرحّل (مشفّرة طرفياً) ⇒ البلوتوث مجرد طريق آخر لنفس المركز.
 * في البداية يرسل كل طرف «MTJR1» للتأكد أن الطرف الآخر متجري.
 */
public final class FramedConn extends Conn {
  public static final byte[] MAGIC = {'M', 'T', 'J', 'R', '1'};

  public FramedConn(InputStream in, OutputStream out, Closeable sock, String addr, Handler h) {
    super(in, out, sock, addr, false, h);
  }

  /** تبادل التحية (يُستدعى قبل start) */
  public void hello() throws IOException {
    out.write(MAGIC);
    out.flush();
    byte[] got = new byte[MAGIC.length];
    readFully(in, got);
    for (int i = 0; i < MAGIC.length; i++) if (got[i] != MAGIC[i]) throw new IOException("not matjari");
  }

  @Override protected void readLoop() throws IOException {
    byte[] h = new byte[5];
    while (true) {
      readFully(in, h);
      int op = h[0];
      int len = ((h[1] & 255) << 24) | ((h[2] & 255) << 16) | ((h[3] & 255) << 8) | (h[4] & 255);
      if (len < 0 || len > MAX_MSG) throw new IOException("too big");
      byte[] p = new byte[len];
      readFully(in, p);
      lastSeen = System.currentTimeMillis();
      if (op == OP_PING) pong(p);
      else if (op == OP_TEXT || op == OP_BIN) deliver(op, p);
      else if (op == OP_CLOSE) return;
    }
  }

  @Override protected void writeFrame(int op, byte[] p) throws IOException {
    int n = p.length;
    out.write(new byte[]{(byte) op, (byte) (n >>> 24), (byte) (n >>> 16), (byte) (n >>> 8), (byte) n});
    out.write(p);
  }
}
