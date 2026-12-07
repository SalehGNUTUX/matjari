/**
 * sync-journal — v2.9.10
 * سجلّ المزامنة المحلي: كل ما أرسله هذا الجهاز وكل ما استقبله (ومن أي جهاز)،
 * بالقيم قبل التغيير وبعده ⇒ يمكن التراجع عن بيانات جهاز معيّن.
 *
 * • يُحفظ في IndexedDB على هذا الجهاز فقط (لا يُزامَن — فيه نسخ كاملة من السجلات).
 * • المصدر: معرّف الجهاز المرسِل (يحمله كل تحديث منذ 2.9.10)، ومعرّف كاتب السجلّ
 *   الأصلي عبر clientID في Y.js حين يكون معروفاً (تحديث مرّ عبر المركز يُنسب لكاتبه).
 * • التراجع يكتب القيم القديمة بمعاملة UNDO_ORIGIN ⇒ تُرسَل لكل الأجهزة، ويُسجَّل في
 *   سجل العمليات. السجلّ الذي تغيّر بعدها على جهاز آخر لا يُمسّ (يُعدّ «تعارضاً»).
 */
import * as Y from 'yjs';
import { getDoc, LOCAL_ORIGIN, COLLECTIONS, audit } from '../store/yjs-store';

/** origin لتحديث قادم من جهاز آخر */
export class SyncFrom { constructor(public from: string) {} }
/** origin للتراجع — يُعامَل في المخزن كتغيير قادم (يُحدِّث الواجهة) ويُرسَل للمجموعة */
export const UNDO_ORIGIN = { matjariUndo: true };

export interface JItem { col: string; k: string; a: 'add' | 'upd' | 'del'; old?: any; cur?: any }
export interface JEntry {
  id?: number;
  t: number;
  dir: 'in' | 'out';
  /** الجهاز صاحب التغيير */
  dev: string;
  /** الجهاز الذي وصل منه (إن اختلف عن صاحبه: عبر المركز) */
  via?: string;
  user?: string;
  items: JItem[];
  /** وقت التراجع عنه */
  undone?: number;
  /** هذا القيد نفسه تراجع */
  undo?: boolean;
  /** تحديثات رُفضت حسب صلاحيات المزامنة (عددها) */
  blocked?: number;
}

const DB = 'matjari-sync-journal';
const STORE = 'j';
const MAX = 5000;
let dbp: Promise<IDBDatabase> | null = null;
const db = () => dbp || (dbp = new Promise((res, rej) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
}));
const tx = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> => {
  const d = await db();
  return new Promise(res => {
    const t = d.transaction(STORE, mode); const s = t.objectStore(STORE);
    const r = fn(s);
    t.oncomplete = () => res(r ? (r as IDBRequest<T>).result : undefined);
    t.onerror = () => res(undefined); t.onabort = () => res(undefined);
  });
};

const listeners = new Set<() => void>();
export const onJournalChange = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const changed = () => listeners.forEach(f => f());

let writes = 0;
const put = async (e: JEntry) => {
  try {
    await tx('readwrite', s => s.add(e));
    if (++writes % 200 === 0) prune();
    changed();
  } catch {}
};
const prune = async () => {
  const n = await tx<number>('readonly', s => s.count());
  if (!n || n <= MAX) return;
  let drop = n - MAX;
  const d = await db();
  const t = d.transaction(STORE, 'readwrite');
  t.objectStore(STORE).openCursor().onsuccess = ev => {
    const c = (ev.target as IDBRequest<IDBCursorWithValue>).result;
    if (c && drop-- > 0) { c.delete(); c.continue(); }
  };
};

/** كل القيود، الأحدث أولاً */
export const getJournal = async (): Promise<JEntry[]> => {
  const all = (await tx<JEntry[]>('readonly', s => s.getAll())) || [];
  return all.reverse();
};
export const clearJournal = async () => { await tx('readwrite', s => s.clear()); changed(); };

const myId = () => localStorage.getItem('matjari_device_id') || '';
const userName = () => { try { const u = JSON.parse(localStorage.getItem('currentUser') || 'null'); return u ? (u.name || u.username || '') : ''; } catch { return ''; } };
const isSync = (o: any) => o instanceof SyncFrom;
const tracked = (o: any) => o === LOCAL_ORIGIN || o === UNDO_ORIGIN || isSync(o);

/** clientID في Y.js ⇒ معرّف الجهاز (من سجلّ الأجهزة) */
const cidMap = (doc: Y.Doc): Map<number, string> => {
  const m = new Map<number, string>();
  doc.getMap<any>('devices').forEach((d: any) => (d?.cids || []).forEach((c: number) => m.set(c, d.id)));
  return m;
};

// ─── تسجيل منع ─────────────────────────────────────────────
const lastBlocked = new Map<string, number>();
/** تحديث رُفض (الجهاز المرسِل لا يملك صلاحية الإرسال أو هذا الجهاز لا يستقبل) — قيد واحد في الدقيقة لكل جهاز */
export const noteBlocked = (from: string) => {
  const now = Date.now();
  const last = lastBlocked.get(from) || 0;
  if (now - last < 60000) return;
  lastBlocked.set(from, now);
  put({ t: now, dir: 'in', dev: from, items: [], blocked: 1 });
};

// ─── المراقبة ─────────────────────────────────────────────
const attached = new WeakSet<Y.Doc>();
export const startJournal = () => {
  const doc = getDoc();
  if (!doc || attached.has(doc)) return;
  attached.add(doc);
  const pending = new Map<Y.Transaction, JItem[]>();
  const authors = new Map<JItem, number>();
  for (const col of ['settings', ...COLLECTIONS] as string[]) {
    const m = doc.getMap<any>(col);
    m.observe((ev, tr) => {
      if (!tracked(tr.origin) || !localStorage.getItem('matjari_sync')) return;
      const list = pending.get(tr) || [];
      ev.keys.forEach((chg, k) => {
        const a = chg.action === 'add' ? 'add' : chg.action === 'update' ? 'upd' : 'del';
        const it: JItem = { col, k, a };
        if (a !== 'add') it.old = chg.oldValue;
        if (a !== 'del') it.cur = m.get(k);
        if (a !== 'del') {
          const item = (m as any)._map?.get(k);
          if (item?.id) authors.set(it, item.id.client);
        }
        list.push(it);
      });
      if (list.length) pending.set(tr, list);
    });
  }
  doc.on('afterTransaction', (tr: Y.Transaction) => {
    const items = pending.get(tr);
    if (!items) return;
    pending.delete(tr);
    const t = Date.now();
    if (!isSync(tr.origin)) {
      items.forEach(i => authors.delete(i));
      put({ t, dir: 'out', dev: myId(), user: userName(), items, ...(tr.origin === UNDO_ORIGIN ? { undo: true } : {}) });
      return;
    }
    // قادم: يُقسَّم حسب صاحب كل سجلّ (قد يمرّ تحديث جهاز عبر جهاز آخر)
    const via = (tr.origin as SyncFrom).from;
    const cids = cidMap(doc);
    const byDev = new Map<string, JItem[]>();
    items.forEach(i => {
      const c = authors.get(i); authors.delete(i);
      const dev = (c !== undefined && cids.get(c)) || via || '?';
      if (!byDev.has(dev)) byDev.set(dev, []);
      byDev.get(dev)!.push(i);
    });
    byDev.forEach((list, dev) => put({ t, dir: 'in', dev, ...(via && via !== dev ? { via } : {}), items: list }));
  });
};

// ─── التراجع ─────────────────────────────────────────────
const same = (a: any, b: any) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; } };

/**
 * التراجع عن قيود (الأحدث أولاً). كل سجلّ يُعاد لقيمته قبل القيد — بشرط أنه
 * لم يتغيّر بعده (وإلا يُترك ويُحسب تعارضاً).
 */
export const undoEntries = async (entries: JEntry[], label = ''): Promise<{ done: number; conflicts: number }> => {
  const doc = getDoc();
  if (!doc) return { done: 0, conflicts: 0 };
  const list = [...entries].filter(e => !e.undone && !e.blocked && e.items.length).sort((a, b) => b.t - a.t || (b.id || 0) - (a.id || 0));
  let done = 0, conflicts = 0;
  doc.transact(() => {
    for (const e of list) {
      for (const it of [...e.items].reverse()) {
        const m = doc.getMap<any>(it.col);
        const now = m.get(it.k);
        if (it.a === 'del') {
          if (m.has(it.k)) { conflicts++; continue; }
          m.set(it.k, it.old); done++;
        } else if (!same(now, it.cur)) {
          conflicts++;
        } else if (it.a === 'add') {
          m.delete(it.k); done++;
        } else {
          m.set(it.k, it.old); done++;
        }
      }
    }
  }, UNDO_ORIGIN);
  const t = Date.now();
  for (const e of list) if (e.id != null) await tx('readwrite', s => s.put({ ...e, undone: t }));
  if (done) audit({ col: 'sync', note: `تراجع عن ${done} تغييراً${label ? ` — ${label}` : ''}${conflicts ? ` (تُرك ${conflicts} عُدّل بعدها)` : ''}` });
  changed();
  return { done, conflicts };
};
