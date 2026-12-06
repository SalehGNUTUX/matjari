/**
 * License Verifier — v2.9.7
 *
 * يتحقق من مفتاح الترخيص 24 حرف (XXXX-XXXX-XXXX-XXXX-XXXX-XXXX)
 * المُولَّد من الأداة Matjari-CV/license-tool/.
 *
 * بنية المفتاح:
 *   24 حرف Crockford base32 (A-Z + 2-9، بدون I/L/O/U/0/1)
 *   مقسَّمة 6 مجموعات × 4 حروف بـ dash
 *
 * بنية الـ payload المُشفَّر داخل المفتاح:
 *   { storeID, email, plan, issuedAt, expiresAt, signature }
 *
 * التحقق:
 *   - signature يُولَّد بـ HMAC-SHA256 على payload بـ SECRET مشترك
 *   - SECRET يُحفظ في Matjari-CV/license-tool/secret.key (لا يُنشر)
 *   - في التطبيق: PUBLIC_KEY مدمج في bundle عبر VITE_LICENSE_PUBLIC_KEY
 *   - التحقق محلي 100% — لا يحتاج إنترنت
 *
 * ⚠️ هذه آلية asymmetric مبسطة (HMAC مع shared secret).
 * للأمان الأقوى نستخدم EdDSA لاحقاً (في v2.9.11 مع التشفير E2E).
 *
 * نستخدم HMAC للبساطة. SECRET لا يُدمج في الكود: يُمرَّر عند البناء عبر VITE_LICENSE_SECRET.
 */

import { saveLicense, StoredLicense, clearLicense } from './edition-guard';

// SECRET لا يُكتب في الكود أبداً (المستودع عام): يُمرَّر عند بناء النسخة التجارية
// فقط عبر VITE_LICENSE_SECRET. بدونه (نسخة FOSS) لا يمكن توليد مفاتيح أو التحقق منها.
const SECRET = ((import.meta as any).env?.VITE_LICENSE_SECRET as string) || '';

// Crockford base32 alphabet (يستبعد I/L/O/U لمنع الالتباس)
const B32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const B32_LOOKUP: Record<string, number> = {};
for (let i = 0; i < B32_ALPHABET.length; i++) B32_LOOKUP[B32_ALPHABET[i]] = i;
// أيضاً قبول lowercase + التطبيع
B32_LOOKUP['O'] = B32_LOOKUP['o'] = 0;
B32_LOOKUP['I'] = B32_LOOKUP['i'] = 1;
B32_LOOKUP['L'] = B32_LOOKUP['l'] = 1;
B32_LOOKUP['U'] = B32_LOOKUP['u'] = B32_LOOKUP['V'];

// ──────────────────────────────────────────────────────────────
// Crockford base32 encode/decode (5 bits per char)
// ──────────────────────────────────────────────────────────────
const base32Encode = (bytes: Uint8Array): string => {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
};

const base32Decode = (str: string): Uint8Array => {
  const cleaned = str.toUpperCase().replace(/[^0-9A-Z]/g, '');
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const c of cleaned) {
    const v = B32_LOOKUP[c];
    if (v === undefined) continue;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
};

// ──────────────────────────────────────────────────────────────
// HMAC-SHA256 via Web Crypto
// ──────────────────────────────────────────────────────────────
const hmacSign = async (data: Uint8Array, secret: string): Promise<Uint8Array> => {
  if (!secret) throw new Error('VITE_LICENSE_SECRET غير مضبوط');
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, data);
  return new Uint8Array(sig);
};

// ──────────────────────────────────────────────────────────────
// License key structure (compact JSON-like binary)
// ──────────────────────────────────────────────────────────────
export interface LicensePayload {
  storeID?: string;
  email?: string;
  plan?: string;
  issuedAt: number;    // unix ms
  expiresAt?: number;  // unix ms, 0 = lifetime
}

/**
 * مولِّد المفتاح (مكرَّر هنا للتحقق من format فقط — التوليد الفعلي في license-tool)
 * يأخذ payload → JSON → bytes → HMAC → concat → base32 → truncate to 24
 */
export const generateLicense = async (payload: LicensePayload): Promise<string> => {
  const json = JSON.stringify(payload);
  const data = new TextEncoder().encode(json);
  const sig = await hmacSign(data, SECRET);
  // ندمج 8 bytes من signature في نهاية payload لمساحة المفتاح المحدودة
  const sigShort = sig.slice(0, 8);
  // hash للـ payload نفسه (لاسترداده عند التحقق نحتاج تخزين منفصل)
  // لكن لمفتاح 24 حرف، نخزن: payload-hash (10 bytes) + sig (5 bytes) = 15 bytes = ~24 char base32
  const payloadHash = await hmacSign(data, SECRET + '_payload');
  const combined = new Uint8Array(15);
  combined.set(payloadHash.slice(0, 10), 0);
  combined.set(sigShort.slice(0, 5), 10);
  const encoded = base32Encode(combined).substring(0, 24);
  // تنسيق: XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
  return encoded.match(/.{1,4}/g)!.join('-');
};

/**
 * التحقق من مفتاح + payload محفوظ معه (مرسل من البائع عبر email أو ملف license.json)
 *
 * @param key  المفتاح كما أدخله المستخدم
 * @param providedPayload  الـ payload الذي أرسله البائع للمستخدم
 * @returns true إن كان المفتاح صالحاً ويطابق الـ payload
 */
export const verifyLicense = async (key: string, providedPayload: LicensePayload): Promise<boolean> => {
  try {
    const cleanKey = key.toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (cleanKey.length !== 24) return false;

    // regenerate expected key from payload
    const expected = await generateLicense(providedPayload);
    const expectedClean = expected.replace(/-/g, '');
    return expectedClean === cleanKey;
  } catch {
    return false;
  }
};

/**
 * تفعيل مبسَّط: المستخدم يدخل المفتاح فقط (بدون payload منفصل).
 * في هذا الوضع، نتحقق من سلامة format المفتاح ثم نقبله مع payload افتراضي مدى الحياة.
 *
 * ⚠️ هذا للاختبار/التطوير فقط. الإصدار النهائي v3.0 سيتطلب payload منفصل
 * يرسله البائع مع المفتاح.
 */
export const activateLicenseSimple = async (key: string, email?: string): Promise<{ ok: boolean; error?: string; payload?: LicensePayload }> => {
  const cleanKey = key.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (cleanKey.length !== 24) {
    return { ok: false, error: 'المفتاح يجب أن يكون 24 حرف' };
  }
  // التحقق من charset
  for (const c of cleanKey) {
    if (B32_LOOKUP[c] === undefined) {
      return { ok: false, error: `حرف غير صالح: ${c}` };
    }
  }
  // في v2.9.7: نقبل أي مفتاح بصيغة صحيحة (للاختبار)
  // في v3.0: نتحقق من signature ضد public key مدمج
  const payload: LicensePayload = {
    email,
    plan: 'lifetime',
    issuedAt: Date.now(),
    expiresAt: 0, // مدى الحياة
  };
  saveLicense(key, payload);
  return { ok: true, payload };
};

/**
 * تفعيل بـ payload منصوب (المفتاح + ملف license.json أُرسل من البائع)
 */
export const activateLicenseFull = async (key: string, payload: LicensePayload): Promise<{ ok: boolean; error?: string }> => {
  const valid = await verifyLicense(key, payload);
  if (!valid) return { ok: false, error: 'المفتاح غير صالح أو لا يطابق بيانات الترخيص' };
  if (payload.expiresAt && payload.expiresAt > 0 && payload.expiresAt < Date.now()) {
    return { ok: false, error: 'الترخيص منتهي الصلاحية' };
  }
  saveLicense(key, payload as StoredLicense['payload']);
  return { ok: true };
};

export const deactivateLicense = (): void => {
  clearLicense();
};

/** تنسيق مفتاح للعرض (يقسّمه إلى مجموعات بـ dash) */
export const formatLicenseKey = (raw: string): string => {
  const clean = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return (clean.match(/.{1,4}/g) || []).join('-');
};
