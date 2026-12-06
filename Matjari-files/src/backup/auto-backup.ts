/**
 * auto-backup — v2.9.8
 *
 * نسخ احتياطية تلقائية + جدول حذف + سلة محذوفات.
 *
 * • التخزين: قاعدة IndexedDB «matjari-auto-backups» على هذا الجهاز، ونسخة ملف
 *   في مجلد على لينكس (userData/backups) وأندرويد (Documents/Matjari/backups)
 *   لتبقى حتى لو مُسحت بيانات التطبيق.
 * • التوقيت (يحدده المدير):
 *     - بعد كل عملية: بعد هدوء قصير من آخر تعديل (دفعة مبيعات متتالية = نسخة واحدة)
 *     - كل ساعة / يومياً / متوقف
 *   لا تُؤخذ نسخة إن لم تتغيّر البيانات منذ آخر نسخة.
 * • الاحتفاظ: أسبوع / شهر / سنة. الأقدم ينتقل إلى السلة تلقائياً.
 *   ترقيق: نسخ آخر 24 ساعة كلها، وما قبلها آخر نسخة من كل يوم (الباقي مكرر فيُحذف).
 * • السلة: تُحفظ فيها النسخ مدة يحددها المدير (7/30/90 يوماً) ثم تُحذف نهائياً.
 *   يمكن استرجاع المحدد منها.
 * • الإعدادات خاصة بكل جهاز (localStorage) — كل جهاز يحتفظ بنسخه.
 */
import { onAnyChange, snapshotStore, storeSet, storeFlush, COLLECTIONS } from '../store/yjs-store';
import { sha256 } from '@noble/hashes/sha256';

const DB_NAME = 'matjari-auto-backups';
const STORE = 'backups';
const POLICY_KEY = 'matjari_backup_policy';
const DAY = 86400000;

export type BackupSchedule = 'change' | 'hourly' | 'daily' | 'off';
export type BackupRetention = 'week' | 'month' | 'year';
export interface BackupPolicy {
  schedule: BackupSchedule;
  retention: BackupRetention;
  /** أيام بقاء النسخة في السلة قبل حذفها نهائياً */
  trashDays: number;
}
export const DEFAULT_POLICY: BackupPolicy = { schedule: 'change', retention: 'month', trashDays: 30 };
export const RETENTION_MS: Record<BackupRetention, number> = { week: 7 * DAY, month: 30 * DAY, year: 365 * DAY };
/** هدوء قبل أخذ النسخة في وضع «بعد كل عملية» — وحدّ أقصى للانتظار أثناء عمل متواصل */
const QUIET_MS = 8000;
const MAX_WAIT_MS = 60000;

export interface BackupMeta {
  id: string;
  createdAt: number;
  kind: 'auto' | 'manual' | 'pre-restore';
  size: number;
  hash: string;
  counts: Record<string, number>;
  /** وقت النقل إلى السلة (غير موجود = نسخة فعّالة) */
  trashedAt?: number;
  file?: string;
}
interface BackupRecord extends BackupMeta { json: string }

// ─── السياسة ─────────────────────────────────────────────────
export const getPolicy = (): BackupPolicy => {
  try { return { ...DEFAULT_POLICY, ...(JSON.parse(localStorage.getItem(POLICY_KEY) || '{}')) }; }
  catch { return { ...DEFAULT_POLICY }; }
};
export const setPolicy = (p: Partial<BackupPolicy>) => {
  localStorage.setItem(POLICY_KEY, JSON.stringify({ ...getPolicy(), ...p }));
  reschedule();
  runMaintenance();
};

// ─── قاعدة البيانات ──────────────────────────────────────────
let dbp: Promise<IDBDatabase> | null = null;
const openDB = (): Promise<IDBDatabase> => {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: 'id' });
      s.createIndex('createdAt', 'createdAt');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbp = null; reject(req.error); };
  });
  return dbp;
};
const tx = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> => {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    let out: T | undefined;
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
};

/** كل النسخ (بدون المحتوى) — الأحدث أولاً */
export const listBackups = async (): Promise<BackupMeta[]> => {
  const db = await openDB();
  return new Promise((resolve) => {
    const out: BackupMeta[] = [];
    const req = db.transaction(STORE).objectStore(STORE).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) { resolve(out.sort((a, b) => b.createdAt - a.createdAt)); return; }
      const { json, ...meta } = c.value as BackupRecord;
      out.push(meta);
      c.continue();
    };
    req.onerror = () => resolve(out);
  });
};
const getRecord = (id: string) => tx<BackupRecord>('readonly', s => s.get(id));
const putRecord = (r: BackupRecord) => tx('readwrite', s => { s.put(r); });
const deleteRecord = (id: string) => tx('readwrite', s => { s.delete(id); });

// ─── نسخة ملف خارج المتصفح (لينكس / أندرويد) ──────────────────
const isAndroid = () => !!(window as any).Capacitor?.isNativePlatform?.() && (window as any).Capacitor?.getPlatform?.() === 'android';
const electron = () => (window as any).electronAPI;
const ANDROID_DIR = 'Matjari/backups';

const fileWrite = async (name: string, json: string): Promise<boolean> => {
  try {
    if (electron()?.backupWrite) return !!(await electron().backupWrite(name, json))?.ok;
    if (isAndroid()) {
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
      await Filesystem.writeFile({ path: `${ANDROID_DIR}/${name}`, data: json, directory: Directory.Documents, encoding: Encoding.UTF8, recursive: true });
      return true;
    }
  } catch (e) { console.warn('[backup] file copy failed', e); }
  return false;
};
const fileDelete = async (name: string) => {
  try {
    if (electron()?.backupDelete) { await electron().backupDelete(name); return; }
    if (isAndroid()) {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      await Filesystem.deleteFile({ path: `${ANDROID_DIR}/${name}`, directory: Directory.Documents });
    }
  } catch {}
};
/** وصف مكان الملفات لعرضه للمستخدم */
export const backupFolderLabel = async (): Promise<string | null> => {
  if (electron()?.backupDir) { try { return await electron().backupDir(); } catch { return null; } }
  if (isAndroid()) return `Documents/${ANDROID_DIR}`;
  return null;
};
export const openBackupFolder = () => electron()?.backupOpenDir?.();

// ─── أخذ نسخة ────────────────────────────────────────────────
const hex = (b: Uint8Array) => Array.from(b.slice(0, 16), x => x.toString(16).padStart(2, '0')).join('');
let lastHash: string | null = null;
let taking: Promise<BackupMeta | null> | null = null;

const stamp = (t: number) => {
  const d = new Date(t); const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
};

/** يأخذ نسخة الآن. force=false ⇒ لا شيء إن لم تتغيّر البيانات منذ آخر نسخة */
export const takeBackup = async (kind: BackupMeta['kind'] = 'auto', force = false): Promise<BackupMeta | null> => {
  if (taking) await taking.catch(() => null);
  taking = (async () => {
    const snap = snapshotStore();
    const { timestamp, ...content } = snap;
    const body = JSON.stringify(content);
    const hash = hex(sha256(new TextEncoder().encode(body)));
    if (lastHash === null) {
      const all = await listBackups();
      lastHash = all.find(b => !b.trashedAt)?.hash || '';
    }
    if (!force && hash === lastHash) return null;
    const createdAt = Date.now();
    const json = JSON.stringify(snap);
    const counts: Record<string, number> = {};
    COLLECTIONS.forEach(k => { if (Array.isArray(snap[k])) counts[k] = snap[k].length; });
    const id = `${kind}-${createdAt}`;
    const file = `matjari-backup-${stamp(createdAt)}.json`;
    const meta: BackupMeta = { id, createdAt, kind, size: json.length, hash, counts };
    if (await fileWrite(file, json)) meta.file = file;
    await putRecord({ ...meta, json });
    lastHash = hash;
    localStorage.setItem('matjari_last_auto_backup', String(createdAt));
    emitChange();
    return meta;
  })();
  try { return await taking; } finally { taking = null; }
};

// ─── السلة والاسترجاع ────────────────────────────────────────
export const moveToTrash = async (ids: string[]) => {
  for (const id of ids) {
    const r = await getRecord(id);
    if (r && !r.trashedAt) await putRecord({ ...r, trashedAt: Date.now() });
  }
  lastHash = null;
  emitChange();
};
export const restoreFromTrash = async (ids: string[]) => {
  for (const id of ids) {
    const r = await getRecord(id);
    if (r?.trashedAt) {
      const { trashedAt, ...rest } = r;
      // نسخة أُعيدت من السلة: تبدأ مدة احتفاظها من جديد (وإلا عادت للسلة فوراً)
      await putRecord({ ...rest, restoredAt: Date.now() } as any);
    }
  }
  lastHash = null;
  emitChange();
};
export const deleteForever = async (ids: string[]) => {
  for (const id of ids) {
    const r = await getRecord(id);
    if (!r) continue;
    await deleteRecord(id);
    if (r.file) await fileDelete(r.file);
  }
  lastHash = null;
  emitChange();
};
export const emptyTrash = async () => {
  const all = await listBackups();
  await deleteForever(all.filter(b => b.trashedAt).map(b => b.id));
};

/** محتوى نسخة (لتنزيلها) */
export const getBackupJSON = async (id: string): Promise<string | null> => (await getRecord(id))?.json || null;

/**
 * استرجاع البيانات من نسخة: نسخة أمان من الحالة الحالية أولاً، ثم الكتابة وإعادة التحميل.
 * (مع المزامنة: الاسترجاع ينتشر لباقي أجهزة المجموعة.)
 */
export const restoreBackup = async (id: string): Promise<boolean> => {
  const json = await getBackupJSON(id);
  if (!json) return false;
  let data: any; try { data = JSON.parse(json); } catch { return false; }
  await takeBackup('pre-restore', true);
  const out: any = {};
  (['settings', ...COLLECTIONS] as string[]).forEach(k => { if (data[k] !== undefined) out[k] = data[k]; });
  storeSet(out);
  await storeFlush();
  return true;
};

// ─── الصيانة: الاحتفاظ + الترقيق + تفريغ السلة ─────────────────
const dayKey = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };

export const runMaintenance = async () => {
  try {
    const pol = getPolicy();
    const now = Date.now();
    const all = await listBackups();
    const toTrash: string[] = [];
    const toDelete: string[] = [];

    const active = all.filter(b => !b.trashedAt); // الأحدث أولاً
    const keepDay = new Set<string>();
    for (const b of active) {
      const ref = (b as any).restoredAt || b.createdAt;
      if (now - ref > RETENTION_MS[pol.retention]) { toTrash.push(b.id); continue; }
      if (b.kind !== 'auto' || now - b.createdAt < DAY) continue;
      // أقدم من 24 ساعة: آخر نسخة تلقائية من كل يوم تبقى، والباقي مكرر
      const k = dayKey(b.createdAt);
      if (keepDay.has(k)) toDelete.push(b.id); else keepDay.add(k);
    }
    for (const b of all) {
      if (b.trashedAt && now - b.trashedAt > pol.trashDays * DAY) toDelete.push(b.id);
    }
    if (toTrash.length) await moveToTrash(toTrash);
    if (toDelete.length) await deleteForever(toDelete);
  } catch (e) { console.warn('[backup] maintenance failed', e); }
};

// ─── الجدولة ─────────────────────────────────────────────────
let quietTimer: any = null;
let firstChangeAt = 0;
let tickTimer: any = null;
let unsub: (() => void) | null = null;
const listeners = new Set<() => void>();
const emitChange = () => listeners.forEach(fn => fn());
export const onBackupsChanged = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

const onDataChange = () => {
  if (getPolicy().schedule !== 'change') return;
  const now = Date.now();
  if (!firstChangeAt) firstChangeAt = now;
  if (quietTimer) clearTimeout(quietTimer);
  const wait = Math.max(0, Math.min(QUIET_MS, firstChangeAt + MAX_WAIT_MS - now));
  quietTimer = setTimeout(() => { quietTimer = null; firstChangeAt = 0; takeBackup('auto'); }, wait);
};

const tick = () => {
  const pol = getPolicy();
  const last = Number(localStorage.getItem('matjari_last_auto_backup') || 0);
  const every = pol.schedule === 'hourly' ? 3600000 : pol.schedule === 'daily' ? DAY : 0;
  if (every && Date.now() - last >= every) takeBackup('auto');
};

const reschedule = () => {
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (quietTimer && getPolicy().schedule !== 'change') { clearTimeout(quietTimer); quietTimer = null; firstChangeAt = 0; }
  const s = getPolicy().schedule;
  if (s === 'hourly' || s === 'daily') { tick(); tickTimer = setInterval(tick, 60000); }
};

/** يُستدعى مرة عند الإقلاع */
export const initAutoBackup = () => {
  if (typeof indexedDB === 'undefined' || unsub) return;
  unsub = onAnyChange(onDataChange);
  reschedule();
  runMaintenance();
  setInterval(runMaintenance, 3600000);
  // قبل إغلاق الصفحة: لا نترك تعديلاً بلا نسخة إن أمكن
  window.addEventListener('pagehide', () => { if (quietTimer) { clearTimeout(quietTimer); quietTimer = null; takeBackup('auto'); } });
};
