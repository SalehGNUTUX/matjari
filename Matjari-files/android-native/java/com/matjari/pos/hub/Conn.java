package com.matjari.pos.hub;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Conn — اتصال برسائل (نص أو ثنائي) فوق مجرى بايتات: WebSocket عبر TCP أو إطارات بلوتوث.
 * لكل اتصال خيط قراءة وخيط كتابة بطابور ⇒ جهاز بطيء (بلوتوث) لا يعطّل الآخرين.
 */
public abstract class Conn implements Relay.Peer {
  public interface Handler {
    void onText(Conn c, String s);
    void onBinary(Conn c, byte[] b);
    void onClose(Conn c);
  }

  /** حدّ ما ينتظر الإرسال لجهاز واحد — أكثر ⇒ الجهاز عالق: نقطع الاتصال */
  static final long MAX_QUEUED = 160L * 1024 * 1024;
  static final int MAX_MSG = 64 * 1024 * 1024;

  protected static final int OP_TEXT = 1, OP_BIN = 2, OP_CLOSE = 8, OP_PING = 9, OP_PONG = 10;
  private static final byte[] EMPTY = new byte[0];
  private static final Object[] POISON = new Object[0];

  protected final InputStream in;
  protected final OutputStream out;
  private final Closeable sock;
  private final String addr;
  private final boolean local;
  protected Handler handler;
  private final LinkedBlockingQueue<Object[]> q = new LinkedBlockingQueue<>();
  private final AtomicLong queued = new AtomicLong();
  private final AtomicBoolean closed = new AtomicBoolean();
  public volatile long lastSeen = System.currentTimeMillis();
  /** حقل حرّ لمن ينشئ الاتصال (رقم المعرّف في الجسر مثلاً) */
  public volatile String tag;

  protected Conn(InputStream in, OutputStream out, Closeable sock, String addr, boolean local, Handler h) {
    this.in = in; this.out = out; this.sock = sock; this.addr = addr; this.local = local; this.handler = h;
  }

  public void setHandler(Handler h) { handler = h; }

  public void start() {
    Thread r = new Thread(() -> {
      try { readLoop(); } catch (Throwable ignored) {} finally { close(); }
    }, "matjari-conn-r");
    r.setDaemon(true);
    Thread w = new Thread(() -> {
      try {
        while (true) {
          Object[] m = q.take();
          if (m == POISON) break;
          byte[] b = (byte[]) m[1];
          writeFrame((Integer) m[0], b);
          queued.addAndGet(-b.length);
          if (q.isEmpty()) out.flush();
        }
      } catch (Throwable ignored) {
      } finally { close(); }
    }, "matjari-conn-w");
    w.setDaemon(true);
    r.start();
    w.start();
  }

  protected abstract void readLoop() throws IOException;
  protected abstract void writeFrame(int op, byte[] payload) throws IOException;

  protected void enqueue(int op, byte[] b) {
    if (closed.get()) return;
    if (queued.addAndGet(b.length) > MAX_QUEUED) { close(); return; }
    q.offer(new Object[]{op, b});
  }

  @Override public void sendText(String s) {
    try { enqueue(OP_TEXT, s.getBytes("UTF-8")); } catch (IOException ignored) {}
  }
  @Override public void sendBinary(byte[] b) { enqueue(OP_BIN, b); }
  public void ping() { enqueue(OP_PING, EMPTY); }
  protected void pong(byte[] b) { enqueue(OP_PONG, b); }

  @Override public boolean isLocal() { return local; }
  @Override public String addr() { return addr; }
  public boolean isClosed() { return closed.get(); }

  @Override public void close() {
    if (!closed.compareAndSet(false, true)) return;
    q.offer(POISON);
    try { sock.close(); } catch (Throwable ignored) {}
    Handler h = handler;
    if (h != null) try { h.onClose(this); } catch (Throwable ignored) {}
  }

  protected void deliver(int op, byte[] data) throws IOException {
    lastSeen = System.currentTimeMillis();
    Handler h = handler;
    if (h == null) return;
    if (op == OP_TEXT) h.onText(this, new String(data, "UTF-8"));
    else if (op == OP_BIN) h.onBinary(this, data);
  }

  // ─── أدوات ───
  protected static void readFully(InputStream in, byte[] b) throws IOException {
    int off = 0;
    while (off < b.length) {
      int n = in.read(b, off, b.length - off);
      if (n < 0) throw new IOException("eof");
      off += n;
    }
  }
  protected static int read1(InputStream in) throws IOException {
    int b = in.read();
    if (b < 0) throw new IOException("eof");
    return b;
  }
}
