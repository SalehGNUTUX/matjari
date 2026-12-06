/**
 * BackupSection — v2.9.8
 * النسخ الاحتياطية التلقائية: التوقيت، مدة الاحتفاظ، السلة (استرجاع المحدد/حذف نهائي).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Archive, Download, RotateCcw, Trash2, Undo2, FolderOpen, Save, XCircle } from 'lucide-react';
import {
  listBackups, BackupMeta, getPolicy, setPolicy, BackupPolicy, takeBackup, moveToTrash, restoreFromTrash,
  deleteForever, emptyTrash, getBackupJSON, restoreBackup, onBackupsChanged, backupFolderLabel, openBackupFolder,
} from '../src/backup/auto-backup';

interface Props { t: any }

const askAdmin = (t: any): boolean => {
  const pass = prompt(t.backup_admin_pass || '🔒 كلمة مرور المدير:');
  if (pass === null) return false;
  if (!(window as any).__matjariValidateAdminPass?.(pass)) { alert(t.wrong_password || 'كلمة المرور خاطئة'); return false; }
  return true;
};

const fmtSize = (n: number) => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
const fmtDate = (t: number) => new Date(t).toLocaleString('ar-MA', { dateStyle: 'short', timeStyle: 'short' });
const KIND: Record<string, string> = { auto: 'تلقائية', manual: 'يدوية', 'pre-restore': 'قبل استرجاع' };

const download = async (b: BackupMeta) => {
  const json = await getBackupJSON(b.id);
  if (!json) return;
  const name = `matjari-backup-${new Date(b.createdAt).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`;
  const isAndroid = !!(window as any).Capacitor?.isNativePlatform?.();
  if (isAndroid) {
    try {
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');
      await Filesystem.writeFile({ path: name, data: json, directory: Directory.Cache, encoding: Encoding.UTF8 });
      const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Cache });
      await Share.share({ title: name, url: uri, dialogTitle: name });
    } catch {}
    return;
  }
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

const Select: React.FC<{ label: string; tip: string; value: any; onChange: (v: string) => void; options: [string, string][] }> =
  ({ label, tip, value, onChange, options }) => (
    <label className="bg-gray-50 dark:bg-[#111827] p-3 rounded-2xl block" title={tip}>
      <span className="text-[10px] font-black text-gray-500 dark:text-gray-400 block mb-1 text-center">{label}</span>
      <select value={String(value)} onChange={e => onChange(e.target.value)}
        className="w-full bg-transparent font-black text-sm text-gray-800 dark:text-white text-center outline-none">
        {options.map(([v, l]) => <option key={v} value={v} className="text-black">{l}</option>)}
      </select>
    </label>
  );

export const BackupSection: React.FC<Props> = ({ t }) => {
  const [items, setItems] = useState<BackupMeta[]>([]);
  const [pol, setPol] = useState<BackupPolicy>(getPolicy());
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [showTrash, setShowTrash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);

  const reload = () => listBackups().then(setItems).catch(() => {});
  useEffect(() => { reload(); backupFolderLabel().then(setFolder); return onBackupsChanged(reload); }, []);

  const active = useMemo(() => items.filter(b => !b.trashedAt), [items]);
  const trash = useMemo(() => items.filter(b => b.trashedAt), [items]);

  const update = (p: Partial<BackupPolicy>) => {
    if (!askAdmin(t)) { setPol(getPolicy()); return; }
    setPolicy(p); setPol(getPolicy());
  };

  const doRestore = async (b: BackupMeta) => {
    if (!window.confirm(t.backup_restore_confirm ||
      `استرجاع البيانات كما كانت في ${fmtDate(b.createdAt)}؟\nتُحفظ نسخة من البيانات الحالية أولاً.\nمع المزامنة: يصل الاسترجاع لكل أجهزة المجموعة.`)) return;
    if (!askAdmin(t)) return;
    setBusy(true);
    const ok = await restoreBackup(b.id);
    setBusy(false);
    if (ok) window.location.reload(); else alert(t.backup_restore_failed || 'تعذّر الاسترجاع');
  };

  const toggle = (id: string) => setSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const selectedTrash = trash.filter(b => sel.has(b.id)).map(b => b.id);
  const daysLeft = (b: BackupMeta) => Math.max(0, Math.ceil((b.trashedAt! + pol.trashDays * 86400000 - Date.now()) / 86400000));

  const Row: React.FC<{ b: BackupMeta; inTrash?: boolean }> = ({ b, inTrash }) => (
    <li className="flex items-center gap-2 bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-2 text-xs dark:text-white">
      {inTrash && <input type="checkbox" checked={sel.has(b.id)} onChange={() => toggle(b.id)} className="w-4 h-4" />}
      <div className="text-right">
        <span className="font-black">{fmtDate(b.createdAt)}</span>
        <span className="text-[10px] text-gray-500 mr-2">{inTrash ? `${t.backup_days_left || 'يُحذف بعد'} ${daysLeft(b)} ${t.days || 'يوم'}` : (KIND[b.kind] || b.kind)}</span>
      </div>
      <div className="flex-1 text-left text-[10px] text-gray-500" title={Object.entries(b.counts).map(([k, v]) => `${k}: ${v}`).join('\n')}>
        {fmtSize(b.size)} · {b.counts.products ?? 0} منتج · {b.counts.sales ?? 0} بيع
      </div>
      <div className="flex gap-1">
        {!inTrash && <>
          <button title={t.backup_download || 'تنزيل'} onClick={() => download(b)} className="p-1.5 rounded-lg bg-emerald-500 text-white"><Download size={13} /></button>
          <button title={t.backup_restore || 'استرجاع البيانات من هذه النسخة'} disabled={busy} onClick={() => doRestore(b)} className="p-1.5 rounded-lg bg-orange-500 text-white disabled:opacity-50"><RotateCcw size={13} /></button>
          <button title={t.backup_to_trash || 'نقل إلى السلة'} onClick={() => moveToTrash([b.id])} className="p-1.5 rounded-lg bg-gray-500 text-white"><Trash2 size={13} /></button>
        </>}
      </div>
    </li>
  );

  const shown = showAll ? active : active.slice(0, 8);

  return (
    <section className="bg-white dark:bg-[#1e293b] p-4 sm:p-8 rounded-2xl sm:rounded-[2.5rem] border border-gray-100 dark:border-white/5 shadow-sm">
      <h2 className="text-lg font-black text-gray-800 dark:text-white flex items-center gap-3 justify-end opacity-80 mb-6">
        {t.auto_backups || 'النسخ الاحتياطية'} <Archive size={20} className="text-primary" />
      </h2>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-3">
        <Select label={t.backup_schedule || 'التوقيت'} value={pol.schedule} onChange={v => update({ schedule: v as any })}
          tip={t.backup_schedule_tip || '«بعد كل عملية»: تُؤخذ نسخة بعد ثوانٍ من آخر تعديل (عدة عمليات متتالية = نسخة واحدة)، ولا تُكرَّر إن لم تتغيّر البيانات'}
          options={[['change', 'بعد كل عملية'], ['hourly', 'كل ساعة'], ['daily', 'يومياً'], ['off', 'متوقف']]} />
        <Select label={t.backup_retention || 'الاحتفاظ'} value={pol.retention} onChange={v => update({ retention: v as any })}
          tip={t.backup_retention_tip || 'النسخ الأقدم من هذه المدة تنتقل إلى السلة تلقائياً. بعد 24 ساعة تبقى آخر نسخة تلقائية من كل يوم'}
          options={[['week', 'أسبوع'], ['month', 'شهر'], ['year', 'سنة']]} />
        <Select label={t.backup_trash_days || 'السلة'} value={pol.trashDays} onChange={v => update({ trashDays: Number(v) })}
          tip={t.backup_trash_tip || 'مدة بقاء النسخ في السلة قبل حذفها نهائياً'}
          options={[['7', '7 أيام'], ['30', '30 يوماً'], ['90', '90 يوماً']]} />
      </div>

      <div className="flex flex-wrap gap-2 items-center mb-4">
        <button onClick={async () => { setBusy(true); await takeBackup('manual', true); setBusy(false); }} disabled={busy}
          className="px-4 py-2.5 rounded-xl bg-primary text-white text-xs font-black flex items-center gap-2 active:scale-95 disabled:opacity-50">
          <Save size={14} /> {t.backup_now || 'نسخة الآن'}
        </button>
        <button onClick={() => { setShowTrash(s => !s); setSel(new Set()); }}
          className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 active:scale-95 ${showTrash ? 'bg-gray-700 text-white' : 'bg-gray-200 dark:bg-gray-700 dark:text-white'}`}>
          <Trash2 size={14} /> {t.backup_trash || 'السلة'} ({trash.length})
        </button>
        {folder && (
          <button onClick={() => openBackupFolder()} title={folder}
            className="px-4 py-2.5 rounded-xl bg-gray-200 dark:bg-gray-700 dark:text-white text-xs font-black flex items-center gap-2">
            <FolderOpen size={14} /> {t.backup_folder || 'المجلد'}
          </button>
        )}
      </div>

      {!showTrash && (
        <>
          {active.length === 0
            ? <p className="text-xs text-gray-500 text-center py-4">{t.backup_none || 'لا توجد نسخ بعد'}</p>
            : <ul className="space-y-1.5">{shown.map(b => <Row key={b.id} b={b} />)}</ul>}
          {active.length > 8 && (
            <button onClick={() => setShowAll(s => !s)} className="text-[11px] font-black text-primary mt-2 mx-auto block">
              {showAll ? (t.show_less || 'عرض أقل') : `${t.show_all || 'عرض الكل'} (${active.length})`}
            </button>
          )}
        </>
      )}

      {showTrash && (
        <>
          {trash.length === 0
            ? <p className="text-xs text-gray-500 text-center py-4">{t.trash_empty || 'السلة فارغة'}</p>
            : <>
              <div className="flex flex-wrap gap-2 mb-2">
                <button onClick={() => setSel(new Set(selectedTrash.length === trash.length ? [] : trash.map(b => b.id)))}
                  className="px-3 py-2 rounded-lg bg-gray-200 dark:bg-gray-700 dark:text-white text-[11px] font-black">
                  {selectedTrash.length === trash.length ? (t.select_none || 'إلغاء التحديد') : (t.select_all || 'تحديد الكل')}
                </button>
                <button disabled={!selectedTrash.length} onClick={async () => { await restoreFromTrash(selectedTrash); setSel(new Set()); }}
                  className="px-3 py-2 rounded-lg bg-emerald-500 text-white text-[11px] font-black flex items-center gap-1 disabled:opacity-40">
                  <Undo2 size={12} /> {t.restore_selected || 'استرجاع المحدد'} ({selectedTrash.length})
                </button>
                <button disabled={!selectedTrash.length} onClick={async () => {
                  if (!window.confirm(t.delete_forever_confirm || 'حذف النسخ المحددة نهائياً؟')) return;
                  if (!askAdmin(t)) return;
                  await deleteForever(selectedTrash); setSel(new Set());
                }} className="px-3 py-2 rounded-lg bg-red-500 text-white text-[11px] font-black flex items-center gap-1 disabled:opacity-40">
                  <XCircle size={12} /> {t.delete_forever || 'حذف نهائي'}
                </button>
                <button onClick={async () => {
                  if (!window.confirm(t.empty_trash_confirm || 'إفراغ السلة نهائياً؟')) return;
                  if (!askAdmin(t)) return;
                  await emptyTrash(); setSel(new Set());
                }} className="px-3 py-2 rounded-lg bg-red-700 text-white text-[11px] font-black">
                  {t.empty_trash || 'إفراغ السلة'}
                </button>
              </div>
              <ul className="space-y-1.5">{trash.map(b => <Row key={b.id} b={b} inTrash />)}</ul>
            </>}
        </>
      )}
    </section>
  );
};
