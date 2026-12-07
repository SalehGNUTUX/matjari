/**
 * AuditSection — v2.9.8
 * سجل العمليات: من غيّر ماذا، ومتى، ومن أي جهاز (يُزامَن بين أجهزة المجموعة).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { History, Search, Download } from 'lucide-react';
import { getAudit, onAuditChange, AuditEntry, getStoreInfo } from '../src/store/yjs-store';

interface Props { t: any; defaultOpen?: boolean }

const COL: Record<string, string> = {
  products: 'المنتجات', customers: 'الزبائن', suppliers: 'الموردون', sales: 'المبيعات', users: 'المستخدمون',
  debts: 'الديون', zakatRecords: 'الزكاة', employeeSessions: 'جلسات الموظفين', supplierInvoices: 'فواتير الموردين',
  supplierDebts: 'ديون الموردين', customInvoices: 'فواتير المحرّر', settings: 'الإعدادات',
  login: 'دخول', logout: 'خروج', sync: 'المزامنة',
};

const describe = (e: AuditEntry): string => {
  if (e.note) return e.note;
  if (e.col === 'login') return 'تسجيل الدخول';
  if (e.col === 'logout') return 'تسجيل الخروج';
  const parts: string[] = [];
  if (e.add?.length) parts.push(`إضافة: ${e.add.join('، ')}`);
  if (e.upd?.length) parts.push(`${e.col === 'settings' ? 'تغيير' : 'تعديل'}: ${e.upd.join('، ')}`);
  if (e.del?.length) parts.push(`حذف: ${e.del.join('، ')}`);
  return parts.join(' — ');
};

const PAGE = 50;

export const AuditSection: React.FC<Props> = ({ t, defaultOpen }) => {
  const [rev, setRev] = useState(0);
  const [q, setQ] = useState('');
  const [col, setCol] = useState('');
  const [dev, setDev] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState(!!defaultOpen);
  const enabled = getStoreInfo().mode === 'yjs';

  useEffect(() => onAuditChange(() => setRev(r => r + 1)), []);

  const all = useMemo(() => getAudit().slice().reverse(), [rev, open]);
  const devices = useMemo(() => {
    const m = new Map<string, string>();
    all.forEach(e => { if (e.dev && !m.has(e.dev)) m.set(e.dev, e.devName || e.dev.slice(0, 6)); });
    return [...m.entries()];
  }, [all]);
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all.filter(e =>
      (!col || e.col === col) && (!dev || e.dev === dev) &&
      (!s || `${describe(e)} ${e.user} ${e.devName}`.toLowerCase().includes(s)));
  }, [all, q, col, dev]);

  const exportCSV = () => {
    const rows = [['الوقت', 'المستخدم', 'الجهاز', 'القسم', 'التفاصيل'],
      ...filtered.map(e => [new Date(e.t).toLocaleString('ar-MA'), e.user, e.devName, COL[e.col] || e.col, describe(e)])];
    const csv = '﻿' + rows.map(r => r.map(x => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `matjari-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  if (!enabled) return null;

  return (
    <section className="bg-white dark:bg-[#1e293b] p-4 sm:p-8 rounded-2xl sm:rounded-[2.5rem] border border-gray-100 dark:border-white/5 shadow-sm">
      <button onClick={() => setOpen(o => !o)} className="w-full text-lg font-black text-gray-800 dark:text-white flex items-center gap-3 justify-end opacity-80"
        title={t.audit_tip || 'كل إضافة أو تعديل أو حذف، مع المستخدم والجهاز والوقت'}>
        <span className="text-xs text-gray-500 font-bold">({all.length})</span> {t.audit_log || 'سجل العمليات'} <History size={20} className="text-primary" />
      </button>

      {open && (
        <div className="mt-6">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 mb-3">
            <label className="sm:col-span-2 flex items-center gap-2 bg-gray-50 dark:bg-[#111827] rounded-xl px-3">
              <Search size={14} className="text-gray-400" />
              <input value={q} onChange={e => { setQ(e.target.value); setLimit(PAGE); }} placeholder={t.search || 'بحث…'}
                className="flex-1 bg-transparent py-2 text-sm dark:text-white outline-none" />
            </label>
            <select value={col} onChange={e => { setCol(e.target.value); setLimit(PAGE); }}
              className="bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-2 text-sm font-bold dark:text-white">
              <option value="">{t.all_sections || 'كل الأقسام'}</option>
              {Object.entries(COL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <select value={dev} onChange={e => { setDev(e.target.value); setLimit(PAGE); }}
              className="bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-2 text-sm font-bold dark:text-white">
              <option value="">{t.all_devices || 'كل الأجهزة'}</option>
              {devices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </div>

          {filtered.length === 0
            ? <p className="text-xs text-gray-500 text-center py-4">{t.audit_empty || 'لا توجد عمليات'}</p>
            : (
              <ul className="space-y-1.5 max-h-[60vh] overflow-y-auto">
                {filtered.slice(0, limit).map((e, i) => (
                  <li key={i} className="bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-2 text-xs dark:text-white">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black">{new Date(e.t).toLocaleString('ar-MA', { dateStyle: 'short', timeStyle: 'medium' })}</span>
                      <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-black">{COL[e.col] || e.col}</span>
                      <span className="text-gray-500 text-[10px]">{e.user || '—'}{e.devName ? ` · ${e.devName}` : ''}</span>
                    </div>
                    <p className="mt-1 text-gray-700 dark:text-gray-300 break-words">{describe(e)}</p>
                  </li>
                ))}
              </ul>
            )}
          <div className="flex justify-between items-center mt-3">
            <button onClick={exportCSV} className="text-[11px] font-black text-primary flex items-center gap-1"><Download size={12} /> {t.export_csv || 'تصدير CSV'}</button>
            {filtered.length > limit && (
              <button onClick={() => setLimit(l => l + PAGE)} className="text-[11px] font-black text-primary">{t.show_more || 'عرض المزيد'} ({filtered.length - limit})</button>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
