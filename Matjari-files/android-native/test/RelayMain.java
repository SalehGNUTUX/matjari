import com.matjari.pos.hub.HubServer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;

/**
 * تشغيل مركز أندرويد (نفس كود Java) على الحاسوب للاختبار:
 *   javac -d /tmp/x android-native/java/com/matjari/pos/hub/*.java android-native/test/RelayMain.java
 *   java -cp /tmp/x RelayMain [port] [staticDir] [beaconPort]
 */
public class RelayMain {
  public static void main(String[] a) throws Exception {
    int port = a.length > 0 ? Integer.parseInt(a[0]) : HubServer.DEFAULT_PORT;
    Path root = a.length > 1 && !a[1].equals("-") ? Paths.get(a[1]) : null;
    HubServer s = new HubServer(port, "", root == null ? null : p -> {
      try { Path f = root.resolve(p).normalize(); return f.startsWith(root) && Files.isRegularFile(f) ? Files.readAllBytes(f) : null; }
      catch (Exception e) { return null; }
    }, m -> System.out.println("[relay-java] " + m));
    if (a.length > 2) s.setBeaconPort(Integer.parseInt(a[2]));
    s.start(true);
    System.out.println("listening " + s.port());
    Thread.currentThread().join();
  }
}
