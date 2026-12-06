/**
 * yjs-store — v2.9.8
 *
 * طبقة التخزين الجديدة: Y.Doc واحد محفوظ في IndexedDB (y-indexeddb).
 * أساس المزامنة بين الأجهزة لاحقاً (P2P / شبكة محلية / بلوتوث).
 *
 * البنية داخل Y.Doc:
 *   - لكل مجموعة (products, sales, ...) خريطة Y.Map: مفتاح = id السجل،
 *     القيمة = { v: السجل كما هو, o: مفتاح ترتيب } — دمج على مستوى السجل.
 *   - settings: خريطة Y.Map بمفتاح لكل حقل إعداد.
 *   - meta: schemaVersion, migratedAt, migratedFrom.
 *
 * ما لا يدخل Y.Doc (خاص بالجهاز): currentUser، الجلسة، بيانات الترخيص.
 *
 * الأمان (هذه النسخة):
 *   - نسخة احتياطية كاملة تلقائية (IndexedDB منفصلة) قبل الترحيل.
 *   - تحقّق بعد الترحيل: كل مجموعة تُقرأ وتُقارن بالأصل. أي اختلاف ⇒
 *     إلغاء الترحيل والعمل بـ localStorage كما كان (وضع legacy).
 *   - المرآة: كل كتابة تُنسخ أيضاً إلى localStorage، فالرجوع إلى 2.9.7
 *     ممكن بلا فقدان بيانات.
 */

import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';

export const COLLECTIONS = [
  'products', 'customers', 'suppliers', 'sales', 'users', 'debts',
  'zakatRecords', 'employeeSessions', 'supplierInvoices', 'supplierDebts', 'customInvoices',
] as const;
export type CollectionKey = typeof COLLECTIONS[number];
export type StoreKey = CollectionKey | 'settings';

const DOC_NAME = 'matjari-doc';
const BACKUP_DB = 'matjari-backups';
const SCHEMA_VERSION = 1;
/** origin للكتابات المحلية — كل ما عداه يُعدّ تغييراً قادماً (مزامنة/استعادة) */
export const LOCAL_ORIGIN = Symbol('matjari-local');

type Entry = { v: any; o: number };

/**
 * إعدادات خاصة بالجهاز — لا تُزامَن (هاتف بورق 58mm وحاسوب بـ A4، لغة/مظهر كل جهاز...).
 * تُحفظ في localStorage (matjari_device_settings). القيمة الموجودة في Y.Doc
 * (من قبل هذه الميزة أو من جهاز آخر) تُستعمل فقط كقيمة أولية إن لم يكن للجهاز قيمته.
 */
export const DEVICE_SETTINGS = [
  'language', 'interfaceLanguage', 'autoDetectLanguage', 'theme',
  'receiptSize', 'printerConfig', 'enableCamera', 'enableHIDScanner',
] as const;
const DEVICE_SETTINGS_KEY = 'matjari_device_settings';
const JOIN_PENDING_KEY = 'matjari_join_pending';
const isDeviceSetting = (k: string) => (DEVICE_SETTINGS as readonly string[]).includes(k);
export type StoreMode = 'yjs' | 'legacy';

export interface StoreInfo {
  mode: StoreMode;
  migratedAt?: number;
  migratedFrom?: string;
  /** سبب العمل بوضع legacy إن فشل الترحيل */
  error?: string;
  hasBackup: boolean;
  /** الجهاز ينضمّ لمجموعة مزامنة: المستند فارغ وينتظر بيانات المجموعة */
  joinPending?: boolean;
}

let doc: Y.Doc | null = null;
let persistence: IndexeddbPersistence | null = null;
let info: StoreInfo = { mode: 'legacy', hasBackup: false };
/** آخر مرجع كُتب/قُرئ لكل سجل — لتجنّب إعادة كتابة السجلات غير المتغيّرة */
const refCache = new Map<StoreKey, Map<string, any>>();
/** مستمعو التغييرات القادمة من خارج هذا الجهاز/الجلسة */
const remoteListeners = new Set<(key: StoreKey) => void>();
/** مستمعو أي تغيير في البيانات (محلي أو قادم) — للنسخ الاحتياطي التلقائي */
const changeListeners = new Set<() => void>();
const notifyChange = () => changeListeners.forEach(fn => { try { fn(); } catch {} });
export const onAnyChange = (fn: () => void): (() => void) => { changeListeners.add(fn); return () => { changeListeners.delete(fn); }; };

// ─── localStorage (المصدر القديم + المرآة) ─────────────────────
const lsRead = (key: string): any => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch { return undefined; }
};
const lsWrite = (key: string, value: any) => {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch (e) { console.warn('[store] localStorage mirror failed for', key, e); }
};

// ─── مقارنة ──────────────────────────────────────────────────
/** مقارنة لا تتأثر بترتيب المفاتيح داخل الكائنات */
const stable = (v: any): any =>
  Array.isArray(v) ? v.map(stable)
  : v && typeof v === 'object' ? Object.keys(v).sort().reduce((o: any, k) => { if (v[k] !== undefined) o[k] = stable(v[k]); return o; }, {})
  : v;
const sameJSON = (a: any, b: any) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

// ─── مفاتيح السجلات ──────────────────────────────────────────
/** مفتاح ثابت لكل سجل: id، ومع تكرار نفس id يُضاف #2، #3 ... (لا يضيع أي سجل) */
const keysFor = (arr: any[]): string[] => {
  const seen = new Map<string, number>();
  return arr.map((rec, i) => {
    const base = rec && rec.id != null && rec.id !== '' ? String(rec.id) : `__noid_${i}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  });
};

const ymap = (key: StoreKey | 'meta') => doc!.getMap<any>(key);

// ─── قراءة ───────────────────────────────────────────────────
const readCollection = (key: CollectionKey): any[] => {
  const m = ymap(key);
  const entries: Array<[string, Entry]> = [];
  m.forEach((val, k) => entries.push([k, val as Entry]));
  entries.sort((a, b) => (a[1].o - b[1].o) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const cache = new Map<string, any>();
  const out = entries.map(([k, e]) => { cache.set(k, e.v); return e.v; });
  refCache.set(key, cache);
  return out;
};

const readSettings = (): any => {
  const m = ymap('settings');
  const dev = lsRead(DEVICE_SETTINGS_KEY) || {};
  if (m.size === 0 && Object.keys(dev).length === 0) return undefined;
  const out: any = {};
  m.forEach((v, k) => { out[k] = v; });
  Object.entries(dev).forEach(([k, v]) => { if (isDeviceSetting(k)) out[k] = v; });
  return out;
};

/** قراءة متزامنة لقيمة محفوظة (بعد initStore) */
export const storeGet = <T,>(key: StoreKey, fallback: T): T => {
  if (info.mode === 'legacy' || !doc) {
    const v = lsRead(key);
    return v === undefined ? fallback : v;
  }
  if (key === 'settings') {
    const s = readSettings();
    return s === undefined ? fallback : s;
  }
  const m = ymap(key);
  // مجموعة لم تُكتب أبداً ⇒ القيمة الافتراضية (مثلاً المستخدمون الافتراضيون)
  if (m.size === 0 && !ymap('meta').get(`has:${key}`)) return fallback;
  return readCollection(key) as unknown as T;
};

// ─── كتابة ───────────────────────────────────────────────────
type Changes = { add: any[]; upd: any[]; del: any[] };
const writeCollection = (key: CollectionKey, arr: any[], ch?: Changes) => {
  const m = ymap(key);
  const meta = ymap('meta');
  const keys = keysFor(arr);
  const cache = refCache.get(key) || new Map<string, any>();
  const keySet = new Set(keys);

  // حذف السجلات التي لم تعد موجودة
  m.forEach((v, k) => { if (!keySet.has(k)) { ch?.del.push((v as Entry).v); m.delete(k); cache.delete(k); } });

  // ترتيب كسري: السجل الموجود يحتفظ بمفتاح ترتيبه، الجديد يأخذ قيمة بين جاريه
  const orderOf = (i: number): number | undefined => {
    const e = m.get(keys[i]) as Entry | undefined;
    return e ? e.o : undefined;
  };
  for (let i = 0; i < arr.length; i++) {
    const k = keys[i];
    const rec = arr[i];
    const existing = m.get(k) as Entry | undefined;
    if (existing) {
      if (cache.get(k) === rec) continue; // نفس المرجع ⇒ لم يتغيّر
      if (sameJSON(existing.v, rec)) { cache.set(k, rec); continue; }
      m.set(k, { v: rec, o: existing.o });
      ch?.upd.push(rec);
    } else {
      let prev: number | undefined;
      for (let j = i - 1; j >= 0 && prev === undefined; j--) prev = orderOf(j);
      let next: number | undefined;
      for (let j = i + 1; j < arr.length && next === undefined; j++) next = orderOf(j);
      const o = prev !== undefined && next !== undefined ? (prev + next) / 2
        : prev !== undefined ? prev + 1
        : next !== undefined ? next - 1
        : i;
      m.set(k, { v: rec, o });
      ch?.add.push(rec);
    }
    cache.set(k, rec);
  }
  refCache.set(key, cache);
  if (!meta.get(`has:${key}`)) meta.set(`has:${key}`, true);
};

const writeSettings = (obj: any, changed?: string[]) => {
  const m = ymap('settings');
  const src = obj || {};
  // إعدادات الجهاز ⇒ localStorage فقط
  const dev: any = {};
  DEVICE_SETTINGS.forEach(k => { if (src[k] !== undefined) dev[k] = src[k]; });
  if (!sameJSON(lsRead(DEVICE_SETTINGS_KEY) || {}, dev)) lsWrite(DEVICE_SETTINGS_KEY, dev);
  m.forEach((_v, k) => { if (!(k in src) && !isDeviceSetting(k)) m.delete(k); });
  Object.entries(src).forEach(([k, v]) => {
    if (isDeviceSetting(k)) return;
    if (v === undefined) { if (m.has(k)) m.delete(k); return; }
    const cur = m.get(k);
    if (cur === v || sameJSON(cur, v)) return;
    m.set(k, v);
    changed?.push(k);
  });
};

/** حفظ قيمة أو أكثر — يكتب في Y.Doc (معاملة واحدة) + مرآة localStorage */
export const storeSet = (data: Partial<Record<StoreKey, any>>) => {
  Object.entries(data).forEach(([k, v]) => lsWrite(k, v));
  if (info.mode !== 'yjs' || !doc) { notifyChange(); return; }
  doc.transact(() => {
    Object.entries(data).forEach(([k, v]) => {
      if (k === 'settings') {
        const changed: string[] = [];
        writeSettings(v, changed);
        if (changed.length) audit({ col: 'settings', upd: changed });
      } else if ((COLLECTIONS as readonly string[]).includes(k)) {
        const ch: Changes = { add: [], upd: [], del: [] };
        writeCollection(k as CollectionKey, Array.isArray(v) ? v : [], ch);
        // جلسات الموظفين تتكرر مع كل دخول/خروج (مسجّلان أصلاً كأحداث) ⇒ لا نسجّلها
        if (k !== 'employeeSessions' && (ch.add.length || ch.upd.length || ch.del.length)) {
          audit({ col: k, add: ch.add.map(labelOf), upd: ch.upd.map(labelOf), del: ch.del.map(labelOf) });
        }
      }
    });
  }, LOCAL_ORIGIN);
};

/** ينتظر حتى تُكتب كل التحديثات المعلّقة في IndexedDB (قبل إعادة التحميل) */
export const storeFlush = async (): Promise<void> => {
  const db: IDBDatabase | undefined = (persistence as any)?.db;
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(['updates'], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch { resolve(); }
  });
};

/** إشعار عند تغيّر قادم من خارج الجلسة (مزامنة لاحقاً) */
export const onRemoteChange = (fn: (key: StoreKey) => void): (() => void) => {
  remoteListeners.add(fn);
  return () => { remoteListeners.delete(fn); };
};

export const getStoreInfo = (): StoreInfo => ({ ...info });
export const getDoc = (): Y.Doc | null => doc;

// ─── النسخ الاحتياطي (IndexedDB منفصلة) ─────────────────────
const openBackupDB = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const req = indexedDB.open(BACKUP_DB, 1);
  req.onupgradeneeded = () => { req.result.createObjectStore('snapshots', { keyPath: 'id' }); };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const snapshotLocalStorage = (): Record<string, any> => {
  const snap: Record<string, any> = { timestamp: new Date().toISOString(), source: 'localStorage' };
  (['settings', ...COLLECTIONS] as StoreKey[]).forEach(k => {
    const v = lsRead(k);
    if (v !== undefined) snap[k] = v;
  });
  return snap;
};

const saveBackup = async (id: string, data: Record<string, any>) => {
  const db = await openBackupDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('snapshots', 'readwrite');
    tx.objectStore('snapshots').put({ id, createdAt: Date.now(), data });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
};

/** النسخة الاحتياطية المأخوذة قبل الترحيل (لتنزيلها أو الاستعادة منها) */
export const getMigrationBackup = async (): Promise<Record<string, any> | null> => {
  try {
    const db = await openBackupDB();
    const rec = await new Promise<any>((resolve) => {
      const req = db.transaction('snapshots').objectStore('snapshots').get('pre-migration-v1');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    db.close();
    return rec?.data || null;
  } catch { return null; }
};

// ─── الترحيل ─────────────────────────────────────────────────

/** يملأ Y.Doc من بيانات (localStorage أو نسخة احتياطية) ثم يتحقق من التطابق */
const fillFrom = (source: Record<string, any>, from: string): string | null => {
  doc!.transact(() => {
    if (source.settings && typeof source.settings === 'object') writeSettings(source.settings);
    COLLECTIONS.forEach(k => { if (Array.isArray(source[k])) writeCollection(k, source[k]); });
    const meta = ymap('meta');
    meta.set('schemaVersion', SCHEMA_VERSION);
    meta.set('migratedAt', Date.now());
    meta.set('migratedFrom', from);
  }, LOCAL_ORIGIN);

  // تحقّق: كل مجموعة تُقرأ من Y.Doc وتُقارن بالأصل
  for (const k of COLLECTIONS) {
    if (!Array.isArray(source[k])) continue;
    if (!sameJSON(readCollection(k), source[k])) return `عدم تطابق في ${k}`;
  }
  if (source.settings && !sameJSON(readSettings(), source.settings)) return 'عدم تطابق في settings';
  return null;
};

const resetDoc = async () => {
  if (persistence) { await persistence.clearData(); persistence = null; }
  doc?.destroy();
  doc = new Y.Doc();
  persistence = new IndexeddbPersistence(DOC_NAME, doc);
  await persistence.whenSynced;
};

const attachRemoteObserver = () => {
  doc!.on('afterTransaction', (tr: Y.Transaction) => {
    if (tr.origin === LOCAL_ORIGIN) { if (tr.changed.size) notifyChange(); return; }
    if (tr.origin === persistence) return;
    const changed = new Set<StoreKey>();
    tr.changed.forEach((_keys, type) => {
      const name = (['settings', ...COLLECTIONS] as StoreKey[]).find(k => doc!.share.get(k) === type);
      if (name) changed.add(name);
    });
    changed.forEach(k => {
      refCache.delete(k);
      // المرآة تبقى مطابقة حتى دون مستخدم مسجّل الدخول
      lsWrite(k, k === 'settings' ? readSettings() : readCollection(k));
      remoteListeners.forEach(fn => fn(k));
    });
    if (changed.size) notifyChange();
  });
};

/**
 * يُستدعى مرة واحدة قبل عرض التطبيق.
 * لا يرمي أخطاء: عند أي فشل يعمل التطبيق بوضع legacy (localStorage) كما في 2.9.7.
 */
export const initStore = async (): Promise<StoreInfo> => {
  // أول إقلاع بعد هذه الميزة: نسخ إعدادات الجهاز الحالية لمكانها الخاص
  if (lsRead(DEVICE_SETTINGS_KEY) === undefined) {
    const cur = lsRead('settings') || {};
    const dev: any = {};
    DEVICE_SETTINGS.forEach(k => { if (cur[k] !== undefined) dev[k] = cur[k]; });
    lsWrite(DEVICE_SETTINGS_KEY, dev);
  }
  if (typeof indexedDB === 'undefined') {
    info = { mode: 'legacy', hasBackup: false, error: 'IndexedDB غير متاح' };
    return info;
  }
  try {
    doc = new Y.Doc();
    persistence = new IndexeddbPersistence(DOC_NAME, doc);
    await persistence.whenSynced;
    const meta = ymap('meta');

    if (localStorage.getItem(JOIN_PENDING_KEY)) {
      // انضمام لمجموعة: لا ترحيل من localStorage — المستند يُملأ من المجموعة
      if (meta.get('schemaVersion')) {
        localStorage.removeItem(JOIN_PENDING_KEY); // وصلت البيانات سابقاً
      } else {
        attachRemoteObserver();
        info = { mode: 'yjs', hasBackup: !!(await getMigrationBackup()), joinPending: true };
        return info;
      }
    }

    if (!meta.get('schemaVersion')) {
      // أول تشغيل لـ 2.9.8: نسخة احتياطية ثم ترحيل ثم تحقق
      const snap = snapshotLocalStorage();
      await saveBackup('pre-migration-v1', snap);
      const err = fillFrom(snap, 'localStorage');
      if (err) {
        await resetDoc(); // لا نترك Y.Doc نصف مُرحَّل
        info = { mode: 'legacy', hasBackup: true, error: err };
        return info;
      }
      await storeFlush();
    }

    attachRemoteObserver();
    // المرآة تعكس IndexedDB دائماً عند الإقلاع (ضمان الرجوع إلى 2.9.7 بلا فقدان)
    (['settings', ...COLLECTIONS] as StoreKey[]).forEach(k => {
      const v = k === 'settings' ? readSettings() : (ymap(k).size || meta.get(`has:${k}`)) ? readCollection(k) : undefined;
      if (v !== undefined) lsWrite(k, v);
    });
    auditOn = true;
    info = {
      mode: 'yjs',
      migratedAt: meta.get('migratedAt'),
      migratedFrom: meta.get('migratedFrom'),
      hasBackup: !!(await getMigrationBackup()),
    };
    return info;
  } catch (e: any) {
    console.error('[store] init failed, falling back to localStorage', e);
    info = { mode: 'legacy', hasBackup: false, error: e?.message || String(e) };
    return info;
  }
};

/**
 * استعادة البيانات من النسخة المأخوذة قبل الترحيل (تراجع).
 * يمسح Y.Doc، يعيد ملأه من النسخة، ويكتبها في localStorage أيضاً.
 */
export const restoreMigrationBackup = async (): Promise<boolean> => {
  const snap = await getMigrationBackup();
  if (!snap) return false;
  (['settings', ...COLLECTIONS] as StoreKey[]).forEach(k => { if (snap[k] !== undefined) lsWrite(k, snap[k]); });
  if (info.mode === 'yjs') {
    await resetDoc();
    const err = fillFrom(snap, 'backup');
    if (err) return false;
    await storeFlush();
  }
  return true;
};

// ─── الانضمام لمجموعة مزامنة ──────────────────────────────────
/**
 * يحضّر هذا الجهاز للانضمام: نسخة احتياطية كاملة لبياناته الحالية، ثم مستند فارغ
 * (لا دمج مع بيانات افتراضية قد تطغى على بيانات المجموعة). بعده: إعادة تحميل.
 */
export const prepareJoin = async (): Promise<void> => {
  const snap: Record<string, any> = { timestamp: new Date().toISOString(), source: 'pre-join' };
  (['settings', ...COLLECTIONS] as StoreKey[]).forEach(k => {
    const v = info.mode === 'yjs' && doc ? storeGet<any>(k, undefined as any) : lsRead(k);
    if (v !== undefined) snap[k] = v;
  });
  await saveBackup('pre-join', snap);
  localStorage.setItem(JOIN_PENDING_KEY, String(Date.now()));
  if (persistence) await persistence.clearData();
  persistence = null;
};

/** وصلت بيانات المجموعة؟ (المستند يحمل schemaVersion من الجهاز المركز) */
export const joinDataArrived = (): boolean => !!doc && !!ymap('meta').get('schemaVersion');

/** إنهاء الانضمام بنجاح: حفظ ثم إعادة تحميل عادية */
export const finishJoin = async () => {
  await storeFlush();
  localStorage.removeItem(JOIN_PENDING_KEY);
};

/** إلغاء الانضمام: استرجاع بيانات الجهاز كما كانت قبله */
export const cancelJoin = async (): Promise<boolean> => {
  try {
    const db = await openBackupDB();
    const rec = await new Promise<any>((resolve) => {
      const req = db.transaction('snapshots').objectStore('snapshots').get('pre-join');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    db.close();
    const snap = rec?.data;
    if (!snap) { localStorage.removeItem(JOIN_PENDING_KEY); return false; }
    await resetDoc();
    const err = fillFrom(snap, 'pre-join');
    await storeFlush();
    localStorage.removeItem(JOIN_PENDING_KEY);
    return !err;
  } catch { localStorage.removeItem(JOIN_PENDING_KEY); return false; }
};

// ─── سجل العمليات (Y.Array «audit» — يُزامَن مع المجموعة) ────────
export interface AuditEntry {
  t: number;            // الوقت
  dev: string;          // معرّف الجهاز
  devName: string;      // اسم الجهاز
  user: string;         // المستخدم المسجّل
  col: string;          // المجموعة (products...) أو حدث (login, sync...)
  add?: string[]; upd?: string[]; del?: string[];
  note?: string;
}
const AUDIT_MAX = 10000;
const AUDIT_NAMES = 20;
/** اسم مختصر لسجل (للعرض في السجل) */
const labelOf = (r: any): string => {
  if (!r || typeof r !== 'object') return String(r);
  const v = r.name || r.username || r.customerName || r.supplierName || r.invoiceNumber || r.title || r.id || '?';
  return String(v).slice(0, 60);
};
const currentUserName = (): string => {
  try { const u = JSON.parse(localStorage.getItem('currentUser') || 'null'); return u ? (u.name || u.username || '') : ''; } catch { return ''; }
};
const deviceInfo = () => {
  let dev = localStorage.getItem('matjari_device_id');
  if (!dev) {
    const b = new Uint8Array(8); crypto.getRandomValues(b);
    dev = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('matjari_device_id', dev);
  }
  const w = window as any;
  const fallback = w.electronAPI ? 'حاسوب لينكس' : w.Capacitor?.isNativePlatform?.() ? 'هاتف أندرويد' : 'متصفح';
  return { dev, devName: localStorage.getItem('matjari_device_name') || fallback };
};
const cap = (a?: string[]) => a && a.length ? (a.length > AUDIT_NAMES ? [...a.slice(0, AUDIT_NAMES), `+${a.length - AUDIT_NAMES}`] : a) : undefined;

/** تسجيل عملية (يُستدعى داخل معاملة storeSet أو منفرداً لأحداث مثل الدخول) */
export const audit = (e: Partial<AuditEntry> & { col: string }) => {
  if (info.mode !== 'yjs' || !doc || !auditOn) return;
  const entry: AuditEntry = { t: Date.now(), ...deviceInfo(), user: currentUserName(), ...e,
    add: cap(e.add), upd: cap(e.upd), del: cap(e.del) } as AuditEntry;
  Object.keys(entry).forEach(k => (entry as any)[k] === undefined && delete (entry as any)[k]);
  const arr = doc.getArray<AuditEntry>('audit');
  const push = () => arr.push([entry]);
  if ((doc as any)._transaction) push(); else doc.transact(push, LOCAL_ORIGIN);
};
let auditOn = false;
export const getAudit = (): AuditEntry[] => doc ? doc.getArray<AuditEntry>('audit').toArray() : [];
export const onAuditChange = (fn: () => void): (() => void) => {
  if (!doc) return () => {};
  const a = doc.getArray('audit'); const h = () => fn();
  a.observe(h); return () => a.unobserve(h);
};
/** تقليم السجل (يقوم به جهاز واحد: المركز أو جهاز بلا مزامنة) */
export const pruneAudit = () => {
  if (!doc) return;
  const a = doc.getArray('audit');
  if (a.length > AUDIT_MAX) doc.transact(() => a.delete(0, a.length - AUDIT_MAX), LOCAL_ORIGIN);
};

/** لقطة كاملة للبيانات الحالية (بصيغة ملف التصدير — قابلة للاستيراد) */
export const snapshotStore = (): Record<string, any> => {
  const snap: Record<string, any> = { timestamp: new Date().toISOString() };
  (['settings', ...COLLECTIONS] as StoreKey[]).forEach(k => {
    const v = info.mode === 'yjs' && doc ? storeGet<any>(k, undefined as any) : lsRead(k);
    if (v !== undefined) snap[k] = v;
  });
  return snap;
};

/** مسح كل البيانات (إعادة تعيين النظام) */
export const clearStore = async () => {
  try { if (persistence) await persistence.clearData(); } catch {}
  persistence = null;
  doc = null;
};
