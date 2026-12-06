/**
 * Anti-Tamper — v2.9.7
 *
 * حماية بسيطة من تعديل تاريخ النظام لتمديد فترة التجريب.
 *
 * الفكرة: نخزّن "آخر تشغيل" مشفَّر AES في 3 مواقع:
 *   1. localStorage
 *   2. IndexedDB
 *   3. (لاحقاً Android/Electron) Capacitor Filesystem في مجلد التطبيق
 *
 * عند كل تشغيل:
 *   - نقرأ القيمة من كل المصادر
 *   - نتحقق أن الوقت الحالي >= آخر تشغيل (إن كان أصغر → تلاعب)
 *   - نتحقق أن المصادر متوافقة (إن اختلفت → تلاعب)
 *   - نحدّث القيمة في كل المصادر
 *
 * ⚠️ ليست حماية مطلقة. تكفي للسوق العادي.
 * أيّ تلاعب يُجمِّد التطبيق ويُظهر رسالة "اكتُشف تلاعب — أعد التثبيت".
 */

import { isFoss } from './edition-guard';

const LK_LAST_SEEN = '__matjari_last_seen';
const LK_TAMPER_FLAG = '__matjari_tamper';
const IDB_NAME = '__matjari_at';
const IDB_STORE = 'state';
const IDB_KEY = 'last_seen';

// مفتاح AES بسيط (مشتق من بيانات ثابتة في الـ bundle)
const AT_KEY_RAW = 'M4tj4r1_AntiTamper_2026_v297_!@#$';

// ──────────────────────────────────────────────────────────────
// AES-GCM encrypt/decrypt
// ──────────────────────────────────────────────────────────────
const getCryptoKey = async (): Promise<CryptoKey> => {
  const raw = new TextEncoder().encode(AT_KEY_RAW);
  const hash = await crypto.subtle.digest('SHA-256', raw);
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
};

const encrypt = async (plaintext: string): Promise<string> => {
  const key = await getCryptoKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(plaintext);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  const combined = new Uint8Array(iv.length + ct.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ct), iv.length);
  return btoa(String.fromCharCode(...combined));
};

const decrypt = async (b64: string): Promise<string | null> => {
  try {
    const key = await getCryptoKey();
    const combined = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const iv = combined.slice(0, 12);
    const ct = combined.slice(12);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return new TextDecoder().decode(pt);
  } catch { return null; }
};

// ──────────────────────────────────────────────────────────────
// IndexedDB helpers (لتخزين موازٍ لـ localStorage)
// ──────────────────────────────────────────────────────────────
const idbOpen = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const idbGet = async (key: string): Promise<string | null> => {
  try {
    const db = await idbOpen();
    return new Promise(resolve => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as string) || null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
};

const idbSet = async (key: string, value: string): Promise<void> => {
  try {
    const db = await idbOpen();
    return new Promise(resolve => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* ignore */ }
};

// ──────────────────────────────────────────────────────────────
// Last-seen-time
// ──────────────────────────────────────────────────────────────
export interface TamperResult {
  ok: boolean;
  reason?: string;
}

/**
 * يُستدعى عند إقلاع التطبيق.
 * يتحقق من سلامة "آخر تشغيل" + يحدّث القيمة الجديدة.
 *
 * FOSS: يتجاوز كل الفحوصات ويُرجع ok دائماً.
 */
export const checkAndUpdateLastSeen = async (): Promise<TamperResult> => {
  if (isFoss()) return { ok: true };

  // فحص رسالة تجميد سابقة
  if (localStorage.getItem(LK_TAMPER_FLAG) === '1') {
    return { ok: false, reason: 'سبق اكتشاف تلاعب في الجهاز' };
  }

  const now = Date.now();

  // قراءة من المصدرين
  const lsEnc = localStorage.getItem(LK_LAST_SEEN);
  const idbEnc = await idbGet(IDB_KEY);

  const lsTime = lsEnc ? Number(await decrypt(lsEnc)) : null;
  const idbTime = idbEnc ? Number(await decrypt(idbEnc)) : null;

  // إن لا قيم سابقة (أول تشغيل) → سجّل وانطلق
  if (lsTime === null && idbTime === null) {
    const encrypted = await encrypt(String(now));
    localStorage.setItem(LK_LAST_SEEN, encrypted);
    await idbSet(IDB_KEY, encrypted);
    return { ok: true };
  }

  // إن المصدران مختلفان كثيراً (> 5 دقائق) → تلاعب
  if (lsTime !== null && idbTime !== null && Math.abs(lsTime - idbTime) > 5 * 60 * 1000) {
    localStorage.setItem(LK_TAMPER_FLAG, '1');
    return { ok: false, reason: 'تضارب في سجلات الزمن — احتمال تلاعب' };
  }

  // أحدث قيمة بين المصادر
  const lastSeen = Math.max(lsTime || 0, idbTime || 0);

  // إن الوقت الحالي < آخر تشغيل (بهامش 5 دقائق للتسامح مع مزامنة الوقت) → تلاعب
  if (now < lastSeen - 5 * 60 * 1000) {
    localStorage.setItem(LK_TAMPER_FLAG, '1');
    return { ok: false, reason: 'تاريخ النظام أقدم من آخر تشغيل — احتمال تلاعب' };
  }

  // كل شيء جيد → حدّث الزمن في كل المصادر
  const encrypted = await encrypt(String(now));
  localStorage.setItem(LK_LAST_SEEN, encrypted);
  await idbSet(IDB_KEY, encrypted);
  return { ok: true };
};

/** لإعادة الضبط (للاختبار فقط — لا تظهر في UI الإنتاج) */
export const resetTamperState = async (): Promise<void> => {
  localStorage.removeItem(LK_LAST_SEEN);
  localStorage.removeItem(LK_TAMPER_FLAG);
  try {
    const db = await idbOpen();
    db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).delete(IDB_KEY);
  } catch { /* ignore */ }
};
