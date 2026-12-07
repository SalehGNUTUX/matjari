package com.matjari.pos.hub;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Relay — منطق المرحّل الأعمى (نسخة Java من sync-relay.js، نفس البروتوكول حرفياً).
 * لا يعرف شيئاً عن طريقة النقل: WebSocket عبر الشبكة أو بلوتوث — كلاهما «Peer».
 *
 *   العميل ← { t:'join', room }      الخادم ← { t:'peers', n }
 *   رسائل ثنائية ⇒ تُمرَّر لكل الأجهزة الأخرى في الغرفة دون فهمها (مشفّرة طرفياً).
 *   طلب الانضمام: pair-listen (محلي فقط) / pair-req / pair-wait / pair-res / pair-done / pair-cancel
 */
public final class Relay {
  public static final int MAX_PENDING_PAIRS = 8;

  /** طرف متصل (WebSocket أو بلوتوث) */
  public interface Peer {
    void sendText(String s);
    void sendBinary(byte[] b);
    /** متصل من نفس الجهاز (127.0.0.1) — وحده يُسمح له بالاستماع لطلبات الانضمام */
    boolean isLocal();
    String addr();
    void close();
  }

  public interface Log { void log(String m); }

  private static final class St { String room; int cid; }

  private final Map<String, Set<Peer>> rooms = new LinkedHashMap<>();
  private final Map<Peer, St> peers = new HashMap<>();
  private final Set<Peer> pairListeners = new LinkedHashSet<>();
  private final Map<Integer, Peer> pending = new HashMap<>();
  private int nextCid = 1;
  private volatile String name = "";
  private final Log log;

  public Relay(String name, Log log) { this.name = name == null ? "" : name; this.log = log != null ? log : m -> {}; }

  private volatile int infoPort;
  private volatile boolean infoBt;
  /** المنفذ وحالة البلوتوث لرسالة info */
  public void setInfoMeta(int port, boolean bt) { infoPort = port; infoBt = bt; }

  public void setName(String n) { name = n == null ? "" : (n.length() > 60 ? n.substring(0, 60) : n); }

  public synchronized void add(Peer p) { peers.put(p, new St()); }

  public synchronized int clientCount() { return peers.size(); }
  public synchronized int roomCount() { return rooms.size(); }

  /** { app:'matjari-hub', v, name, port, rooms, pairing } — للاكتشاف (HTTP و UDP) */
  public synchronized String hubInfo(int port, boolean bt) {
    return MiniJson.obj("app", "matjari-hub", "v", 1, "name", name, "port", port,
        "rooms", new ArrayList<>(rooms.keySet()), "pairing", !pairListeners.isEmpty(), "bt", bt ? Boolean.TRUE : null);
  }

  private void announce(String room) {
    Set<Peer> set = rooms.get(room);
    if (set == null) return;
    String m = MiniJson.obj("t", "peers", "n", set.size() - 1);
    for (Peer p : set) p.sendText(m);
  }

  private void toListeners(String s) { for (Peer l : pairListeners) l.sendText(s); }

  private static String cut(String s, int n) { if (s == null) return ""; return s.length() > n ? s.substring(0, n) : s; }

  public void onText(Peer ws, String text) {
    Map<String, Object> msg = MiniJson.parse(text);
    if (msg == null) return;
    String t = MiniJson.str(msg, "t");
    if (t == null) return;
    synchronized (this) {
      St st = peers.get(ws);
      if (st == null) return;
      switch (t) {
        case "join": {
          String room = MiniJson.str(msg, "room");
          if (room == null || st.room != null || !room.matches("^[a-f0-9]{16,64}$")) return;
          st.room = room;
          Set<Peer> set = rooms.get(room);
          if (set == null) { set = new LinkedHashSet<>(); rooms.put(room, set); }
          set.add(ws);
          log.log("join " + room.substring(0, 8) + " from " + ws.addr() + " (" + set.size() + ")");
          announce(room);
          return;
        }
        case "info": // معلومات المركز عبر اتصال قائم (البلوتوث — لا HTTP هناك)
          ws.sendText(hubInfo(infoPort, infoBt));
          return;
        case "pair-listen":
          if (ws.isLocal()) pairListeners.add(ws);
          return;
        case "pair-req": {
          String pub = MiniJson.str(msg, "pub");
          if (st.room != null || st.cid != 0 || pub == null || !pub.matches("^[0-9a-f]{64}$")) return;
          if (pairListeners.isEmpty() || pending.size() >= MAX_PENDING_PAIRS) {
            ws.sendText(MiniJson.obj("t", "pair-res", "ok", false, "reason", pairListeners.isEmpty() ? "no-hub" : "busy"));
            return;
          }
          int cid = nextCid++;
          st.cid = cid;
          pending.put(cid, ws);
          log.log("pair request " + cid + " from " + ws.addr());
          toListeners(MiniJson.obj("t", "pair-req", "cid", cid, "id", cut(MiniJson.str(msg, "id"), 32),
              "name", cut(MiniJson.str(msg, "name"), 40), "platform", cut(MiniJson.str(msg, "platform"), 12),
              "pub", pub, "addr", ws.addr()));
          ws.sendText(MiniJson.obj("t", "pair-wait"));
          return;
        }
        case "pair-res": {
          double c = MiniJson.num(msg, "cid");
          if (!pairListeners.contains(ws) || Double.isNaN(c)) return;
          int cid = (int) c;
          Peer target = pending.remove(cid);
          if (target == null) return;
          boolean ok = MiniJson.bool(msg, "ok");
          target.sendText(MiniJson.obj("t", "pair-res", "ok", ok, "hubPub", cut(MiniJson.str(msg, "hubPub"), 64),
              "data", cut(MiniJson.str(msg, "data"), 4096), "reason", ok ? null : "rejected"));
          St ts = peers.get(target);
          if (ts != null) ts.cid = 0;
          toListeners(MiniJson.obj("t", "pair-done", "cid", cid));
          return;
        }
        default:
      }
    }
  }

  public void onBinary(Peer ws, byte[] data) {
    List<Peer> targets;
    synchronized (this) {
      St st = peers.get(ws);
      if (st == null || st.room == null) return;
      Set<Peer> set = rooms.get(st.room);
      if (set == null) return;
      targets = new ArrayList<>(set);
    }
    for (Peer p : targets) if (p != ws) p.sendBinary(data);
  }

  public synchronized void onClose(Peer ws) {
    St st = peers.remove(ws);
    pairListeners.remove(ws);
    if (st == null) return;
    if (st.cid != 0 && pending.remove(st.cid) != null) toListeners(MiniJson.obj("t", "pair-cancel", "cid", st.cid));
    if (st.room == null) return;
    Set<Peer> set = rooms.get(st.room);
    if (set == null) return;
    set.remove(ws);
    if (set.isEmpty()) rooms.remove(st.room); else announce(st.room);
  }

  public synchronized List<Peer> all() { return new ArrayList<>(peers.keySet()); }
}
