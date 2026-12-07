import com.matjari.pos.hub.*;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * اختبار ذاتي لكود المركز (Java) على الحاسوب:
 * النداء، الفحص، رسائل كبيرة، البلوتوث (نفس الإطارات فوق TCP)، والعميل الأصلي مع مرحّل Node.
 *   java -cp OUT HubSelfTest [host:port لمرحّل Node]
 */
public class HubSelfTest {
  static int fails = 0;
  static void ok(boolean c, String m) { System.out.println((c ? "✅ " : "❌ ") + m); if (!c) fails++; }

  static class Box implements Conn.Handler {
    final BlockingQueue<Object> q = new LinkedBlockingQueue<>();
    public void onText(Conn c, String s) { q.add(s); }
    public void onBinary(Conn c, byte[] b) { q.add(b); }
    public void onClose(Conn c) { q.add("CLOSED"); }
    byte[] bin() throws Exception {
      long end = System.currentTimeMillis() + 10000;
      while (true) { Object o = q.poll(end - System.currentTimeMillis(), TimeUnit.MILLISECONDS); if (o == null) return null; if (o instanceof byte[]) return (byte[]) o; }
    }
    String text(String sub) throws Exception {
      long end = System.currentTimeMillis() + 8000;
      while (true) { Object o = q.poll(end - System.currentTimeMillis(), TimeUnit.MILLISECONDS); if (o == null) return null; if (o instanceof String && ((String) o).contains(sub)) return (String) o; }
    }
  }

  static String readAll(InputStream in) throws Exception {
    ByteArrayOutputStream b = new ByteArrayOutputStream(); byte[] buf = new byte[4096]; int n;
    while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
    return b.toString("UTF-8");
  }

  public static void main(String[] a) throws Exception {
    Random rnd = new Random();
    int port = 48300 + rnd.nextInt(100), bport = 48450 + rnd.nextInt(40);
    HubServer hub = new HubServer(port, "مركز أندرويد", p -> {
      try { return p.equals("index.html") ? "<h1>matjari</h1>".getBytes("UTF-8") : null; } catch (Exception e) { return null; }
    }, null);
    hub.setBeaconPort(bport);
    hub.setBt(true);
    hub.start(true);
    Map<String, String> heard = Discovery.listen(3500, bport);
    boolean heardOk = false;
    for (Map.Entry<String, String> e : heard.entrySet()) if (e.getKey().endsWith(":" + port) && e.getValue().contains("مركز أندرويد") && e.getValue().contains("\"bt\":true")) heardOk = true;
    ok(heardOk, "نداء UDP من مركز Java: " + heard.keySet());
    String info = Discovery.probe("127.0.0.1:" + port, 1500);
    ok(info != null && info.contains("matjari-hub"), "GET /matjari-hub: " + info);
    ok(Discovery.probe("127.0.0.1:1", 500) == null, "منفذ مغلق ⇒ لا مركز");
    List<String> found = Collections.synchronizedList(new ArrayList<String>());
    long t0 = System.currentTimeMillis();
    Discovery.scan(Arrays.asList("127.0.0"), port, 800, 48, (h, j) -> found.add(h), null, new AtomicBoolean());
    ok(found.contains("127.0.0.1:" + port), "مسح الشبكة وجد المركز في " + (System.currentTimeMillis() - t0) + "ms");

    String room = "0123456789abcdef0123456789abcdef";
    String join = "{\"t\":\"join\",\"room\":\"" + room + "\"}";
    Box ba = new Box(), bb = new Box();
    WsConn A = WsConn.connect("127.0.0.1", port, 3000, ba); A.start();
    WsConn B = WsConn.connect("127.0.0.1", port, 3000, bb); B.start();
    A.sendText(join);
    B.sendText(join);
    ok(ba.text("\"n\":1") != null, "A يرى جهازاً آخر في الغرفة");
    byte[] big = new byte[5 * 1024 * 1024 + 7]; new Random(1).nextBytes(big);
    A.sendBinary(big);
    byte[] got = bb.bin();
    ok(got != null && Arrays.equals(got, big), "رسالة 5MB وصلت سليمة (عميل Java ⇒ خادم Java)");

    // بلوتوث: نفس الإطارات فوق مقبس محلي
    ServerSocket ss = new ServerSocket(0);
    Box bc = new Box();
    Socket cs = new Socket("127.0.0.1", ss.getLocalPort());
    Socket srv = ss.accept();
    FramedConn hubSide = new FramedConn(srv.getInputStream(), srv.getOutputStream(), srv, "AA:BB", null);
    FramedConn C = new FramedConn(cs.getInputStream(), cs.getOutputStream(), cs, "hub", bc);
    Thread th = new Thread(() -> { try { hubSide.hello(); } catch (Exception e) { e.printStackTrace(); } });
    th.start();
    C.hello();
    th.join();
    hub.attach(hubSide);
    C.start();
    C.sendText(join);
    ok(bc.text("\"n\":2") != null, "جهاز بلوتوث دخل نفس الغرفة (3 أجهزة)");
    byte[] small = "مشفّر".getBytes("UTF-8");
    B.sendBinary(small);
    byte[] g2 = bc.bin();
    ok(g2 != null && Arrays.equals(g2, small), "رسالة من WebSocket وصلت جهاز البلوتوث");
    ba.bin(); // A استلم الرسالة نفسها
    byte[] big2 = Arrays.copyOf(big, 2 * 1024 * 1024);
    C.sendBinary(big2);
    byte[] g3 = ba.bin();
    ok(g3 != null && Arrays.equals(g3, big2), "رسالة 2MB من البلوتوث وصلت WebSocket");
    C.close();
    ok(ba.text("\"n\":1") != null, "خروج جهاز البلوتوث ⇒ تحديث العدد");

    Box bp = new Box();
    WsConn P = WsConn.connect("127.0.0.1", port, 3000, bp); P.start();
    StringBuilder pub = new StringBuilder(); for (int i = 0; i < 32; i++) pub.append("ab");
    P.sendText("{\"t\":\"pair-req\",\"id\":\"x\",\"name\":\"n\",\"platform\":\"android\",\"pub\":\"" + pub + "\"}");
    ok(bp.text("no-hub") != null, "طلب انضمام بلا تطبيق مركز ⇒ no-hub");

    try (Socket s = new Socket("127.0.0.1", port)) {
      s.getOutputStream().write("GET /some/route HTTP/1.1\r\nHost: x\r\n\r\n".getBytes("ISO-8859-1"));
      String r = readAll(s.getInputStream());
      ok(r.startsWith("HTTP/1.1 200") && r.contains("<h1>matjari</h1>"), "مسار غير موجود ⇒ index.html (تطبيق صفحة واحدة)");
    }
    hub.stop();
    ok(Discovery.probe("127.0.0.1:" + port, 500) == null, "إيقاف المركز يغلق المنفذ");

    if (a.length > 0) { // العميل الأصلي ⇒ مرحّل Node (أندرويد عضو في مركز لينكس)
      String[] hp = a[0].split(":");
      Box n1 = new Box(), n2 = new Box();
      WsConn X = WsConn.connect(hp[0], Integer.parseInt(hp[1]), 3000, n1); X.start();
      WsConn Y = WsConn.connect(hp[0], Integer.parseInt(hp[1]), 3000, n2); Y.start();
      X.sendText(join);
      Y.sendText(join);
      ok(n1.text("\"n\":1") != null, "عميل Java مع مرحّل Node: الانضمام");
      X.sendBinary(big);
      byte[] g4 = n2.bin();
      ok(g4 != null && Arrays.equals(g4, big), "عميل Java ⇐⇒ مرحّل Node: 5MB سليمة");
    }
    System.out.println(fails == 0 ? "✅ كل الاختبارات نجحت" : "❌ " + fails + " فشل");
    System.exit(fails);
  }
}
