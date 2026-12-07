package com.matjari.pos.hub;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * JSON صغير جداً بلا مكتبات (يعمل على أندرويد وعلى JVM للاختبار).
 * يقرأ كائناً مسطّحاً { "k": "نص" | رقم | true/false/null } — رسائل المرحّل لا تحتاج أكثر،
 * وأي قيمة متداخلة تُتخطّى. ويكتب كائنات بسيطة تحوي نصوصاً وأرقاماً وقوائم نصوص.
 */
public final class MiniJson {
  private MiniJson() {}

  /** null إن لم يكن النص كائناً صالحاً */
  public static Map<String, Object> parse(String s) {
    try {
      P p = new P(s);
      p.ws();
      Map<String, Object> m = new HashMap<>();
      p.expect('{');
      p.ws();
      if (p.peek() == '}') { p.i++; return m; }
      while (true) {
        p.ws();
        String k = p.str();
        p.ws(); p.expect(':'); p.ws();
        Object v = p.value();
        if (v != SKIP) m.put(k, v);
        p.ws();
        char c = p.next();
        if (c == '}') return m;
        if (c != ',') return null;
      }
    } catch (RuntimeException e) {
      return null;
    }
  }

  private static final Object SKIP = new Object();

  private static final class P {
    final String s; int i = 0;
    P(String s) { this.s = s; }
    char peek() { if (i >= s.length()) throw new IllegalStateException(); return s.charAt(i); }
    char next() { char c = peek(); i++; return c; }
    void ws() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }
    void expect(char c) { if (next() != c) throw new IllegalStateException(); }
    String str() {
      expect('"');
      StringBuilder b = new StringBuilder();
      while (true) {
        char c = next();
        if (c == '"') return b.toString();
        if (c == '\\') {
          char e = next();
          switch (e) {
            case 'n': b.append('\n'); break;
            case 't': b.append('\t'); break;
            case 'r': b.append('\r'); break;
            case 'b': b.append('\b'); break;
            case 'f': b.append('\f'); break;
            case 'u': b.append((char) Integer.parseInt(s.substring(i, i + 4), 16)); i += 4; break;
            default: b.append(e);
          }
        } else b.append(c);
      }
    }
    Object value() {
      char c = peek();
      if (c == '"') return str();
      if (c == '{' || c == '[') { skipNested(); return SKIP; }
      if (s.startsWith("true", i)) { i += 4; return Boolean.TRUE; }
      if (s.startsWith("false", i)) { i += 5; return Boolean.FALSE; }
      if (s.startsWith("null", i)) { i += 4; return null; }
      int st = i;
      while (i < s.length() && "+-0123456789.eE".indexOf(s.charAt(i)) >= 0) i++;
      if (st == i) throw new IllegalStateException();
      return Double.parseDouble(s.substring(st, i));
    }
    void skipNested() {
      int depth = 0;
      while (true) {
        char c = next();
        if (c == '"') { i--; str(); continue; }
        if (c == '{' || c == '[') depth++;
        else if (c == '}' || c == ']') { if (--depth == 0) return; }
      }
    }
  }

  // ─── الكتابة ──────────────────────────────────────────────
  public static String quote(String s) {
    StringBuilder b = new StringBuilder(s.length() + 2).append('"');
    for (int k = 0; k < s.length(); k++) {
      char c = s.charAt(k);
      switch (c) {
        case '"': b.append("\\\""); break;
        case '\\': b.append("\\\\"); break;
        case '\n': b.append("\\n"); break;
        case '\r': b.append("\\r"); break;
        case '\t': b.append("\\t"); break;
        default:
          if (c < 0x20) b.append(String.format("\\u%04x", (int) c)); else b.append(c);
      }
    }
    return b.append('"').toString();
  }

  /** يكتب كائناً من أزواج (مفتاح، قيمة): القيم نص/رقم/منطقي/List<String>/null (يُحذف) */
  public static String obj(Object... kv) {
    StringBuilder b = new StringBuilder("{");
    boolean first = true;
    for (int k = 0; k + 1 < kv.length; k += 2) {
      Object v = kv[k + 1];
      if (v == null) continue;
      if (!first) b.append(',');
      first = false;
      b.append(quote(String.valueOf(kv[k]))).append(':').append(val(v));
    }
    return b.append('}').toString();
  }

  @SuppressWarnings("unchecked")
  private static String val(Object v) {
    if (v instanceof String) return quote((String) v);
    if (v instanceof Boolean) return v.toString();
    if (v instanceof Double) { double d = (Double) v; return d == Math.rint(d) ? Long.toString((long) d) : v.toString(); }
    if (v instanceof Number) return v.toString();
    if (v instanceof List) {
      StringBuilder b = new StringBuilder("[");
      boolean f = true;
      for (Object o : (List<Object>) v) { if (!f) b.append(','); f = false; b.append(val(o)); }
      return b.append(']').toString();
    }
    if (v instanceof Raw) return ((Raw) v).json;
    return quote(v.toString());
  }

  /** JSON جاهز يُدرج كما هو */
  public static final class Raw { final String json; public Raw(String j) { json = j; } }

  public static String str(Map<String, Object> m, String k) { Object v = m.get(k); return v instanceof String ? (String) v : null; }
  public static double num(Map<String, Object> m, String k) { Object v = m.get(k); return v instanceof Double ? (Double) v : Double.NaN; }
  public static boolean bool(Map<String, Object> m, String k) { return Boolean.TRUE.equals(m.get(k)); }
}
