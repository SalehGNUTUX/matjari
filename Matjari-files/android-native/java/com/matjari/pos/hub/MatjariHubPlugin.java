package com.matjari.pos.hub;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * MatjariHub — جسر المزامنة الأصلي في أندرويد (v2.9.9):
 *   • هاتف أندرويد كمركز: خادم المرحّل + النداء + خدمة أمامية + استماع بلوتوث
 *   • عضو أندرويد: اتصالات أصلية (WebSocket أو بلوتوث) بدل WebSocket الصفحة
 *     — الصفحة https://localhost لا تصل دائماً إلى ws://IP (محتوى مختلط)
 *   • البحث عن المراكز: نداءات UDP + فحص الشبكة + الأجهزة المقترنة بالبلوتوث
 * الرسائل الثنائية تعبر الجسر بـ base64.
 */
@SuppressLint("MissingPermission")
@CapacitorPlugin(
    name = "MatjariHub",
    permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_CONNECT }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
    }
)
public class MatjariHubPlugin extends Plugin {
  private static HubServer hub;      // يبقى ما دامت العملية حيّة (حتى لو أُعيد إنشاء النشاط)
  private static BtLink bt;
  private final Map<String, Conn> socks = new ConcurrentHashMap<>();
  private final ExecutorService io = Executors.newCachedThreadPool();
  private final AtomicBoolean scanStop = new AtomicBoolean();

  // ─── أدوات ───
  private BluetoothAdapter adapter() {
    try {
      BluetoothManager m = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
      return m != null ? m.getAdapter() : null;
    } catch (Throwable e) { return null; }
  }

  private boolean btPermitted() {
    return Build.VERSION.SDK_INT < 31 || getPermissionState("bluetooth") == PermissionState.GRANTED;
  }

  private static JSArray arr(List<String> l) { JSArray a = new JSArray(); for (String s : l) a.put(s); return a; }

  private HubServer.Static assets() {
    final AssetManager am = getContext().getAssets();
    return path -> {
      try (InputStream in = am.open("public/" + path)) {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        return b.toByteArray();
      } catch (IOException e) { return null; }
    };
  }

  private void startBt() {
    BluetoothAdapter ad = adapter();
    if (hub == null || ad == null || !ad.isEnabled() || !btPermitted()) return;
    try {
      if (bt == null) bt = new BtLink(ad, hub);
      bt.start();
      hub.setBt(true);
    } catch (Throwable e) { hub.setBt(false); }
  }

  // ─── المركز ───
  @PluginMethod
  public void hubStart(PluginCall call) {
    final int port = call.getInt("port", HubServer.DEFAULT_PORT);
    final String name = call.getString("name", "");
    io.execute(() -> {
      try {
        synchronized (MatjariHubPlugin.class) {
          if (hub != null && hub.isRunning() && hub.port() != port) { stopHubInternal(); }
          if (hub == null || !hub.isRunning()) {
            hub = new HubServer(port, name, assets(), null);
            hub.start(true);
          }
          hub.relay().setName(name);
          startBt();
        }
        HubService.start(getContext(), name == null || name.isEmpty() ? "المركز يعمل — الأجهزة تتزامن عبره" : "المجموعة: " + name);
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("port", hub.port());
        r.put("addresses", arr(HubServer.lanAddresses()));
        r.put("bt", bt != null && bt.isRunning());
        call.resolve(r);
      } catch (Throwable e) {
        JSObject r = new JSObject();
        r.put("ok", false);
        r.put("error", e instanceof java.net.BindException ? "المنفذ " + port + " مستخدم من تطبيق آخر" : String.valueOf(e.getMessage()));
        call.resolve(r);
      }
    });
  }

  private static void stopHubInternal() {
    if (bt != null) bt.stop();
    bt = null;
    if (hub != null) hub.stop();
    hub = null;
  }

  @PluginMethod
  public void hubStop(PluginCall call) {
    synchronized (MatjariHubPlugin.class) { stopHubInternal(); }
    HubService.stop(getContext());
    JSObject r = new JSObject();
    r.put("ok", true);
    call.resolve(r);
  }

  @PluginMethod
  public void hubInfo(PluginCall call) {
    JSObject r = new JSObject();
    r.put("running", hub != null && hub.isRunning());
    r.put("addresses", arr(HubServer.lanAddresses()));
    r.put("bt", bt != null && bt.isRunning());
    if (hub != null) { r.put("port", hub.port()); r.put("clients", hub.relay().clientCount()); }
    call.resolve(r);
  }

  // ─── البحث في الشبكة ───
  @PluginMethod
  public void discover(PluginCall call) {
    final int ms = call.getInt("ms", 3500);
    io.execute(() -> {
      WifiManager.MulticastLock lock = null;
      try {
        WifiManager wm = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        lock = wm.createMulticastLock("matjari:discover");
        lock.setReferenceCounted(false);
        lock.acquire();
      } catch (Throwable ignored) {}
      Map<String, String> found = Discovery.listen(ms, HubServer.BEACON_PORT);
      try { if (lock != null) lock.release(); } catch (Throwable ignored) {}
      JSArray hubs = new JSArray();
      for (Map.Entry<String, String> e : found.entrySet()) {
        JSObject h = new JSObject();
        h.put("host", e.getKey());
        h.put("json", e.getValue());
        hubs.put(h);
      }
      JSObject r = new JSObject();
      r.put("hubs", hubs);
      r.put("addresses", arr(HubServer.lanAddresses()));
      call.resolve(r);
    });
  }

  @PluginMethod
  public void probe(PluginCall call) {
    final String host = call.getString("host", "");
    final int ms = call.getInt("ms", 1200);
    io.execute(() -> {
      JSObject r = new JSObject();
      String j = Discovery.probe(host, ms);
      if (j != null) r.put("json", j);
      call.resolve(r);
    });
  }

  /** فحص الشبكات: يرسل «scanFound» لكل مركز و«scanProgress» ثم يُنهي الاستدعاء */
  @PluginMethod
  public void scan(PluginCall call) {
    JSArray netsArr = call.getArray("nets", new JSArray());
    final List<String> nets = new ArrayList<>();
    for (int i = 0; i < netsArr.length(); i++) { String n = netsArr.optString(i, ""); if (n.matches("^\\d+\\.\\d+\\.\\d+$")) nets.add(n); }
    final int port = call.getInt("port", HubServer.DEFAULT_PORT);
    final int ms = call.getInt("ms", 1200);
    scanStop.set(false);
    io.execute(() -> {
      Discovery.scan(nets, port, ms, 64, (host, json) -> {
        JSObject e = new JSObject();
        e.put("host", host);
        e.put("json", json);
        notifyListeners("scanFound", e);
      }, (done, total) -> {
        JSObject e = new JSObject();
        e.put("done", done);
        e.put("total", total);
        notifyListeners("scanProgress", e);
      }, scanStop);
      call.resolve();
    });
  }

  @PluginMethod
  public void scanStop(PluginCall call) { scanStop.set(true); call.resolve(); }

  // ─── اتصالات العضو (WebSocket أو بلوتوث) ───
  private Conn.Handler handlerFor(final String id) {
    return new Conn.Handler() {
      @Override public void onText(Conn c, String s) {
        JSObject e = new JSObject(); e.put("id", id); e.put("ev", "text"); e.put("data", s);
        notifyListeners("sock", e);
      }
      @Override public void onBinary(Conn c, byte[] b) {
        JSObject e = new JSObject(); e.put("id", id); e.put("ev", "bin"); e.put("data", Base64.encodeToString(b, Base64.NO_WRAP));
        notifyListeners("sock", e);
      }
      @Override public void onClose(Conn c) {
        socks.remove(id);
        JSObject e = new JSObject(); e.put("id", id); e.put("ev", "close");
        notifyListeners("sock", e);
      }
    };
  }

  /** host = "IP:PORT" أو "bt:AA:BB:CC:DD:EE:FF" */
  @PluginMethod
  public void sockOpen(PluginCall call) {
    final String id = call.getString("id", "");
    final String host = call.getString("host", "");
    final int ms = call.getInt("ms", 4000);
    io.execute(() -> {
      JSObject r = new JSObject();
      try {
        Conn c;
        if (host.startsWith("bt:")) {
          BluetoothAdapter ad = adapter();
          if (ad == null || !ad.isEnabled()) throw new IOException("البلوتوث مغلق");
          if (!btPermitted()) throw new IOException("لا إذن للبلوتوث");
          c = BtLink.connect(ad, host.substring(3), handlerFor(id));
        } else {
          int k = host.lastIndexOf(':');
          c = WsConn.connect(host.substring(0, k), Integer.parseInt(host.substring(k + 1)), ms, handlerFor(id));
        }
        socks.put(id, c);
        c.start();
        r.put("ok", true);
      } catch (Throwable e) {
        r.put("ok", false);
        r.put("error", String.valueOf(e.getMessage()));
      }
      call.resolve(r);
    });
  }

  @PluginMethod
  public void sockSend(PluginCall call) {
    Conn c = socks.get(call.getString("id", ""));
    if (c != null) {
      String text = call.getString("text");
      String b64 = call.getString("b64");
      if (text != null) c.sendText(text);
      else if (b64 != null) c.sendBinary(Base64.decode(b64, Base64.NO_WRAP));
    }
    call.resolve();
  }

  @PluginMethod
  public void sockClose(PluginCall call) {
    Conn c = socks.remove(call.getString("id", ""));
    if (c != null) c.close();
    call.resolve();
  }

  // ─── البلوتوث ───
  @PluginMethod
  public void btState(PluginCall call) {
    BluetoothAdapter ad = adapter();
    JSObject r = new JSObject();
    r.put("supported", ad != null);
    r.put("permitted", btPermitted());
    r.put("enabled", ad != null && btPermitted() && ad.isEnabled());
    r.put("hubListening", bt != null && bt.isRunning());
    call.resolve(r);
  }

  /** طلب إذن البلوتوث (أندرويد 12+) ثم تشغيله إن كان مغلقاً */
  @PluginMethod
  public void btRequest(PluginCall call) {
    if (!btPermitted()) { requestPermissionForAlias("bluetooth", call, "btPermCb"); return; }
    btEnableAndResolve(call);
  }

  @PermissionCallback
  private void btPermCb(PluginCall call) { btEnableAndResolve(call); }

  private void btEnableAndResolve(PluginCall call) {
    BluetoothAdapter ad = adapter();
    if (ad != null && btPermitted() && !ad.isEnabled()) {
      try {
        Intent i = new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
      } catch (Throwable ignored) {}
    }
    if (hub != null) startBt();
    btState(call);
  }

  @PluginMethod
  public void btDevices(PluginCall call) {
    BluetoothAdapter ad = adapter();
    JSArray list = new JSArray();
    if (ad != null && btPermitted() && ad.isEnabled()) {
      for (BluetoothDevice d : ad.getBondedDevices()) {
        JSObject o = new JSObject();
        o.put("address", d.getAddress());
        o.put("name", d.getName() == null ? d.getAddress() : d.getName());
        list.put(o);
      }
    }
    JSObject r = new JSObject();
    r.put("devices", list);
    call.resolve(r);
  }

  /** هل الجهاز المقترن مركز متجري؟ ⇒ معلومات المركز عبر رسالة info */
  @PluginMethod
  public void btProbe(PluginCall call) {
    final String mac = call.getString("address", "");
    io.execute(() -> {
      JSObject r = new JSObject();
      BluetoothAdapter ad = adapter();
      if (ad == null || !btPermitted() || !ad.isEnabled()) { call.resolve(r); return; }
      final String[] got = {null};
      final Object lock = new Object();
      Conn c = null;
      try {
        c = BtLink.connect(ad, mac, new Conn.Handler() {
          @Override public void onText(Conn x, String s) {
            if (s.contains("\"matjari-hub\"")) synchronized (lock) { got[0] = s; lock.notifyAll(); }
          }
          @Override public void onBinary(Conn x, byte[] b) {}
          @Override public void onClose(Conn x) { synchronized (lock) { lock.notifyAll(); } }
        });
        c.start();
        c.sendText("{\"t\":\"info\"}");
        synchronized (lock) { if (got[0] == null) lock.wait(5000); }
      } catch (Throwable ignored) {
      } finally { if (c != null) c.close(); }
      if (got[0] != null) r.put("json", got[0]);
      call.resolve(r);
    });
  }

  @PluginMethod
  public void btSettings(PluginCall call) {
    try { getContext().startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Throwable ignored) {}
    call.resolve();
  }

  /** إذن الإشعارات (أندرويد 13+) — لإظهار «المركز يعمل» */
  @PluginMethod
  public void notifRequest(PluginCall call) {
    if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
      requestPermissionForAlias("notifications", call, "notifCb");
      return;
    }
    call.resolve();
  }

  @PermissionCallback
  private void notifCb(PluginCall call) { call.resolve(); }

  // ─── v2.9.10: التحديث من داخل التطبيق ─────────────────────────
  // التنزيل في الكاش (cache-path في FileProvider) ثم شاشة التثبيت النظامية — لا تثبيت صامت.
  private final AtomicBoolean updCancel = new AtomicBoolean(false);
  private volatile boolean updBusy = false;

  @PluginMethod
  public void appInfo(PluginCall call) {
    JSObject r = new JSObject();
    try {
      android.content.pm.PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
      r.put("version", pi.versionName);
      r.put("code", Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode);
    } catch (Throwable ignored) {}
    call.resolve(r);
  }

  @PluginMethod
  public void updateDownload(PluginCall call) {
    final String url = call.getString("url", "");
    final String name = call.getString("name", "matjari-update.apk");
    final long size = call.getLong("size", 0L);
    final String sha = call.getString("sha256", "");
    if (!url.startsWith("https://github.com/") || name.contains("/") || !name.endsWith(".apk")) { call.reject("رابط غير صالح"); return; }
    if (updBusy) { call.reject("ثمّة تنزيل جارٍ"); return; }
    updBusy = true; updCancel.set(false);
    io.execute(() -> {
      java.io.File dir = new java.io.File(getContext().getCacheDir(), "updates");
      dir.mkdirs();
      java.io.File dest = new java.io.File(dir, name), part = new java.io.File(dir, name + ".part");
      try {
        java.io.File[] old = dir.listFiles();
        if (old != null) for (java.io.File f : old) if (!f.getName().equals(name) && !f.getName().equals(name + ".part")) f.delete();
        if (dest.exists() && (size == 0 || dest.length() == size) && (sha.isEmpty() || sha.equalsIgnoreCase(sha256(dest)))) {
          JSObject r = new JSObject(); r.put("ok", true); r.put("file", dest.getAbsolutePath()); call.resolve(r); return;
        }
        long from = part.exists() && part.length() < size ? part.length() : 0;
        if (from == 0) part.delete();
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(30000); c.setReadTimeout(60000);
        c.setRequestProperty("User-Agent", "Matjari-Android");
        if (from > 0) c.setRequestProperty("Range", "bytes=" + from + "-");
        int code = c.getResponseCode();
        if (code != 200 && code != 206) throw new IOException("HTTP " + code);
        if (code == 200) from = 0;
        long total = size > 0 ? size : (from + c.getContentLengthLong());
        try (InputStream in = c.getInputStream(); java.io.FileOutputStream out = new java.io.FileOutputStream(part, from > 0)) {
          byte[] buf = new byte[65536]; int n; long got = from; long last = 0;
          while ((n = in.read(buf)) != -1) {
            if (updCancel.get()) { JSObject r = new JSObject(); r.put("ok", false); r.put("cancelled", true); call.resolve(r); return; }
            out.write(buf, 0, n); got += n;
            long now = System.currentTimeMillis();
            if (now - last > 250 || got == total) {
              last = now;
              JSObject e = new JSObject(); e.put("received", got); e.put("total", total);
              notifyListeners("updateProgress", e);
            }
          }
        }
        if (size > 0 && part.length() != size) throw new IOException("الحجم لا يطابق");
        if (!sha.isEmpty() && !sha.equalsIgnoreCase(sha256(part))) { part.delete(); throw new IOException("البصمة لا تطابق المنشورة — حُذفت الحزمة"); }
        dest.delete();
        if (!part.renameTo(dest)) throw new IOException("تعذّر حفظ الحزمة");
        JSObject r = new JSObject(); r.put("ok", true); r.put("file", dest.getAbsolutePath()); call.resolve(r);
      } catch (Throwable t) {
        JSObject r = new JSObject(); r.put("ok", false); r.put("error", String.valueOf(t.getMessage())); call.resolve(r);
      } finally { updBusy = false; }
    });
  }

  /** نص صغير من GitHub (قائمة الإصدارات، SHA256SUMS.txt) — بلا قيود CORS في WebView */
  @PluginMethod
  public void fetchText(PluginCall call) {
    final String url = call.getString("url", "");
    if (!url.startsWith("https://github.com/") && !url.startsWith("https://api.github.com/")) { call.reject("رابط غير مسموح"); return; }
    io.execute(() -> {
      try {
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
        c.setConnectTimeout(15000); c.setReadTimeout(20000);
        c.setRequestProperty("User-Agent", "Matjari-Android");
        c.setRequestProperty("Accept", "application/vnd.github+json");
        int code = c.getResponseCode();
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        try (InputStream in = code < 400 ? c.getInputStream() : c.getErrorStream()) {
          byte[] b = new byte[16384]; int n; while (in != null && (n = in.read(b)) != -1 && bo.size() < 4_000_000) bo.write(b, 0, n);
        }
        JSObject r = new JSObject(); r.put("status", code); r.put("text", bo.toString("UTF-8")); call.resolve(r);
      } catch (Throwable t) { call.reject(String.valueOf(t.getMessage())); }
    });
  }

  @PluginMethod
  public void updateCancel(PluginCall call) { updCancel.set(true); call.resolve(); }

  /** يفتح مثبّت النظام؛ إن نقص إذن «تثبيت تطبيقات غير معروفة» يفتح إعداده ويعيد needsPermission */
  @PluginMethod
  public void updateInstall(PluginCall call) {
    java.io.File f = new java.io.File(call.getString("file", ""));
    java.io.File dir = new java.io.File(getContext().getCacheDir(), "updates");
    JSObject r = new JSObject();
    try {
      if (!f.exists() || !dir.getCanonicalPath().equals(f.getParentFile().getCanonicalPath())) { r.put("ok", false); r.put("error", "الحزمة غير موجودة"); call.resolve(r); return; }
      if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
        Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, android.net.Uri.parse("package:" + getContext().getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        r.put("ok", false); r.put("needsPermission", true); call.resolve(r); return;
      }
      android.net.Uri uri = androidx.core.content.FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
      Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
      getContext().startActivity(i);
      r.put("ok", true);
    } catch (Throwable t) { r.put("ok", false); r.put("error", String.valueOf(t.getMessage())); }
    call.resolve(r);
  }

  @PluginMethod
  public void openUrl(PluginCall call) {
    String url = call.getString("url", "");
    if (url.startsWith("https://github.com/") || url.startsWith("https://codeberg.org/") || url.startsWith("https://gnutux.codeberg.page/")) {
      try { getContext().startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Throwable ignored) {}
    }
    call.resolve();
  }

  // v2.9.10: مشاركة التطبيق نفسه (ملف APK المثبّت) — بلوتوث، Nearby Share، تيليغرام…
  // تُنسخ الحزمة من sourceDir إلى cache/share (cache-path في FileProvider) ثم نافذة المشاركة.
  @PluginMethod
  public void shareApk(PluginCall call) {
    final String title = call.getString("title", "مشاركة متجري");
    io.execute(() -> {
      JSObject r = new JSObject();
      try {
        android.content.pm.ApplicationInfo ai = getContext().getApplicationInfo();
        String ver = "";
        try { ver = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName; } catch (Throwable ignored) {}
        java.io.File dir = new java.io.File(getContext().getCacheDir(), "share");
        dir.mkdirs();
        java.io.File[] old = dir.listFiles();
        if (old != null) for (java.io.File f : old) f.delete();
        java.io.File out = new java.io.File(dir, "matjari-" + (ver == null || ver.isEmpty() ? "app" : ver.replaceAll("[^0-9A-Za-z._-]", "")) + ".apk");
        try (InputStream in = new java.io.FileInputStream(ai.sourceDir); java.io.OutputStream os = new java.io.FileOutputStream(out)) {
          byte[] b = new byte[65536]; int n;
          while ((n = in.read(b)) != -1) os.write(b, 0, n);
        }
        android.net.Uri uri = androidx.core.content.FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", out);
        Intent send = new Intent(Intent.ACTION_SEND).setType("application/vnd.android.package-archive")
          .putExtra(Intent.EXTRA_STREAM, uri)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent chooser = Intent.createChooser(send, title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        getContext().startActivity(chooser);
        r.put("ok", true);
      } catch (Throwable t) { r.put("ok", false); r.put("error", String.valueOf(t.getMessage())); }
      call.resolve(r);
    });
  }

  private static String sha256(java.io.File f) throws Exception {
    java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
    try (InputStream in = new java.io.FileInputStream(f)) {
      byte[] b = new byte[65536]; int n;
      while ((n = in.read(b)) != -1) md.update(b, 0, n);
    }
    StringBuilder sb = new StringBuilder();
    for (byte x : md.digest()) sb.append(String.format("%02x", x));
    return sb.toString();
  }

  @Override protected void handleOnDestroy() {
    for (Conn c : socks.values()) c.close();
    socks.clear();
    // المركز يبقى (الخدمة الأمامية) — النشاط قد يُعاد إنشاؤه
  }
}
