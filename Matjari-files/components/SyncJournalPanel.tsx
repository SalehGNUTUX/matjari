/**
 * SyncJournalPanel — v2.9.10
 * سجل المزامنة على هذا الجهاز: ما أرسله وما استقبله من كل جهاز، مع التراجع
 * عن تغيير واحد أو عن كل ما أرسله جهاز معيّن. للمدير أو مشرف المزامنة.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Undo2, Ban, Loader2, ChevronDown } from 'lucide-react';
import { getJournal, onJournalChange, undoEntries, JEntry } from '../src/sync/sync-journal';
import { listDevices, getDeviceId } from '../src/sync/lan-sync';
import { askSyncManager, askConfirm } from './PasswordDialog';

const COL: Record<string, string> = {
  products: 'المنتجات', customers: 'الزبائن', suppliers: 'الموردون', sales: 'المبيعات', users: 'المستخدمون',
  debts: 'الديون', zakatRecords: 'الزكاة', employeeSessions: 'جلسات الموظفين', supplierInvoices: 'فواتير الموردين',
  supplierDebts: 'ديون الموردين', customInvoices: 'فواتير المحرّر', settings: 'الإعدادات',
};
const A: Record<string, string> = { add: 'إضافة', upd: 'تعديل', del: 'حذف' };
const label = (v: any, k: string): string => {
  const r = v?.v ?? v;
  if (r && typeof r === 'object') return String(r.name || r.username || r.customerName || r.supplierName || r.invoiceNumber || r.title || r.id || k).slice(0, 50);
  return k;
};
const PAGE = 40;

export const SyncJournalPanel: React.FC<{ t: any }> = ({ t }) => {
  const [rev, setRev] = useState(0);
  const [items, setItems] = useState<JEntry[]>([]);
  const [dev, setDev] = useState('');
  const [dir, setDir] = useState<'' | 'in' | 'out'>('');
  const [limit, setLimit] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => onJournalChange(() => setRev(r => r + 1)), []);
  useEffect(() => { getJournal().then(setItems); }, [rev]);

  const me = getDeviceId();
  const names = useMemo(() => {
    const m = new Map<string, string>();
    listDevices().forEach(d => m.set(d.id, d.name));
    return m;
  }, [items]);
  const nameOf = (id: string) => id === me ? (t.sync_this || 'هذا الجهاز') : names.get(id) || (id && id !== '?' ? id.slice(0, 6) : (t.sync_unknown_dev || 'جهاز غير معروف'));

  /** إحصاء لكل جهاز: ما استقبله هذا الجهاز منه، وما رُفض */
  const stats = useMemo(() => {
    const s = new Map<string, { inN: number; outN: number; blocked: number; undoable: number }>();
    const get = (id: string) => { if (!s.has(id)) s.set(id, { inN: 0, outN: 0, blocked: 0, undoable: 0 }); return s.get(id)!; };
    for (const e of items) {
      const x = get(e.dev);
      if (e.blocked) x.blocked += e.blocked;
      else if (e.dir === 'in') x.inN += e.items.length;
      else x.outN += e.items.length;
      if (!e.blocked && !e.undone && !e.undo && e.items.length) x.undoable++;
    }
    return [...s.entries()].sort((a, b) => (a[0] === me ? -1 : b[0] === me ? 1 : 0));
  }, [items, me]);

  const filtered = useMemo(() => items.filter(e => (!dev || e.dev === dev) && (!dir || e.dir === dir)), [items, dev, dir]);

  const run = async (list: JEntry[], what: string) => {
    if (!list.length) return;
    if (!await askConfirm(`${what}\n${t.sync_undo_confirm || 'تُعاد السجلات لقيمها السابقة على كل أجهزة المجموعة. ما عُدّل بعدها يُترك كما هو.'}`)) return;
    if (!(await askSyncManager())) return;
    setBusy(true);
    const r = await undoEntries(list, what);
    setBusy(false);
    setMsg(`${t.sync_undo_done || 'تمّ التراجع عن'} ${r.done}${r.conflicts ? ` — ${t.sync_undo_conflicts || 'تُرك'} ${r.conflicts} ${t.sync_undo_conflicts2 || 'لأنها عُدّلت بعدها'}` : ''}`);
  };

  return (
    <div className="bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl mb-4 space-y-3 dark:text-white">
      <p className="text-[10px] font-black text-gray-500 dark:text-gray-400 text-center"
        title={t.sync_journal_tip || 'كل ما أرسله هذا الجهاز وما استقبله من كل جهاز — محفوظ على هذا الجهاز فقط'}>
        {t.sync_journal || 'سجل المزامنة على هذا الجهاز'}
      </p>

      {stats.length === 0 && <p className="text-xs text-gray-500 text-center">{t.sync_journal_empty || 'لا شيء بعد'}</p>}
      <ul className="space-y-1.5">
        {stats.map(([id, x]) => (
          <li key={id} className="flex items-center gap-2 text-xs flex-wrap bg-white dark:bg-[#1e293b] rounded-xl px-3 py-2">
            <button onClick={() => { setDev(dev === id ? '' : id); setLimit(PAGE); }} className={`font-black ${dev === id ? 'text-primary' : ''}`}>{nameOf(id)}</button>
            {x.outN > 0 && <span className="text-[10px] text-sky-600 flex items-center gap-0.5" title={t.sync_sent || 'أرسل'}><ArrowUpRight size={11} /> <bdi>{x.outN}</bdi></span>}
            {x.inN > 0 && <span className="text-[10px] text-emerald-600 flex items-center gap-0.5" title={t.sync_received_from || 'استقبلناه منه'}><ArrowDownLeft size={11} /> <bdi>{x.inN}</bdi></span>}
            {x.blocked > 0 && <span className="text-[10px] text-red-500 flex items-center gap-0.5" title={t.sync_blocked_tip || 'تحديثات رُفضت حسب صلاحيات المزامنة'}><Ban size={11} /> <bdi>{x.blocked}</bdi></span>}
            <span className="flex-1" />
            {x.undoable > 0 && (
              <button disabled={busy} onClick={() => run(items.filter(e => e.dev === id), `${t.sync_undo_all_from || 'التراجع عن كل ما أرسله'} «${nameOf(id)}»`)}
                className="text-[10px] font-black text-orange-600 flex items-center gap-1 disabled:opacity-40"
                title={t.sync_undo_all_tip || 'يعيد كل ما أضافه أو عدّله أو حذفه هذا الجهاز (حسب سجل هذا الجهاز)'}>
                <Undo2 size={11} /> {t.sync_undo_all || 'تراجع عن الكل'}
              </button>
            )}
          </li>
        ))}
      </ul>

      {items.length > 0 && (
        <>
          <div className="flex gap-2 text-[10px] font-black">
            {(['', 'in', 'out'] as const).map(d => (
              <button key={d} onClick={() => { setDir(d); setLimit(PAGE); }}
                className={`px-3 py-1 rounded-full ${dir === d ? 'bg-primary text-white' : 'bg-white dark:bg-[#1e293b]'}`}>
                {d === '' ? (t.all || 'الكل') : d === 'in' ? (t.sync_in || 'المستقبَل') : (t.sync_out || 'المرسَل')}
              </button>
            ))}
            {dev && <button onClick={() => setDev('')} className="px-3 py-1 rounded-full bg-white dark:bg-[#1e293b]">{nameOf(dev)} ✕</button>}
          </div>
          <ul className="space-y-1.5 max-h-[50vh] overflow-y-auto">
            {filtered.slice(0, limit).map(e => <Row key={e.id} e={e} nameOf={nameOf} busy={busy} t={t}
              onUndo={() => run([e], `${t.sync_undo_one || 'التراجع عن تغيير'} ${nameOf(e.dev)} (${new Date(e.t).toLocaleString('ar-MA', { timeStyle: 'short', dateStyle: 'short' })})`)} />)}
          </ul>
          {filtered.length > limit && (
            <button onClick={() => setLimit(l => l + PAGE)} className="w-full text-[11px] font-black text-primary flex items-center justify-center gap-1">
              <ChevronDown size={12} /> {t.show_more || 'عرض المزيد'} (<bdi>{filtered.length - limit}</bdi>)
            </button>
          )}
        </>
      )}
      {busy && <Loader2 size={16} className="animate-spin mx-auto text-primary" />}
      {msg && <p className="text-xs text-center font-bold text-primary">{msg}</p>}
    </div>
  );
};

const Row: React.FC<{ e: JEntry; nameOf: (id: string) => string; busy: boolean; onUndo: () => void; t: any }> = ({ e, nameOf, busy, onUndo, t }) => {
  const groups = new Map<string, string[]>();
  e.items.forEach(i => {
    const k = `${A[i.a]} ${COL[i.col] || i.col}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(i.col === 'settings' ? i.k : label(i.a === 'del' ? i.old : i.cur, i.k));
  });
  return (
    <li className={`bg-white dark:bg-[#1e293b] rounded-xl px-3 py-2 text-xs ${e.undone ? 'opacity-50' : ''}`}>
      <div className="flex items-center gap-2 flex-wrap">
        {e.blocked ? <Ban size={12} className="text-red-500" /> : e.dir === 'in' ? <ArrowDownLeft size={12} className="text-emerald-600" /> : <ArrowUpRight size={12} className="text-sky-600" />}
        <span className="font-black">{nameOf(e.dev)}</span>
        {e.via && <span className="text-[10px] text-gray-500">{t.sync_via || 'عبر'} {nameOf(e.via)}</span>}
        <span className="text-[10px] text-gray-500">{new Date(e.t).toLocaleString('ar-MA', { dateStyle: 'short', timeStyle: 'medium' })}</span>
        {e.user && <span className="text-[10px] text-gray-500">· {e.user}</span>}
        {e.undo && <span className="text-[10px] text-orange-600 font-black">{t.sync_is_undo || 'تراجع'}</span>}
        {e.undone && <span className="text-[10px] text-orange-600 font-black">{t.sync_undone || 'تمّ التراجع عنه'}</span>}
        <span className="flex-1" />
        {!e.blocked && !e.undone && !e.undo && e.items.length > 0 && (
          <button disabled={busy} onClick={onUndo} className="p-1 rounded-lg bg-orange-500 text-white disabled:opacity-40" title={t.sync_undo || 'تراجع'}><Undo2 size={11} /></button>
        )}
      </div>
      <p className="mt-1 text-gray-600 dark:text-gray-300 break-words">
        {e.blocked ? (t.sync_blocked_note || 'رُفضت تحديثات منه حسب صلاحيات المزامنة')
          : [...groups.entries()].map(([k, v]) => `${k}: ${v.slice(0, 8).join('، ')}${v.length > 8 ? ` +${v.length - 8}` : ''}`).join(' — ')}
      </p>
    </li>
  );
};
