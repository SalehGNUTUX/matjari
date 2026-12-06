/**
 * StorageSection — v2.9.8
 * حالة التخزين (Y.js / IndexedDB) + تنزيل نسخة ما قبل الترحيل + التراجع إليها.
 */
import React, { useEffect, useState } from 'react';
import { Database, Download, RotateCcw } from 'lucide-react';
import { getStoreInfo, getMigrationBackup, restoreMigrationBackup, StoreInfo } from '../src/store/yjs-store';

interface Props { t: any; isRTL?: boolean; }

export const StorageSection: React.FC<Props> = ({ t }) => {
  const [info] = useState<StoreInfo>(() => getStoreInfo());
  const [hasBackup, setHasBackup] = useState(info.hasBackup);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => { getMigrationBackup().then(b => setHasBackup(!!b)); }, []);

  const download = async () => {
    const b = await getMigrationBackup();
    if (!b) return;
    const blob = new Blob([JSON.stringify(b, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `matjari-pre-2.9.8-backup-${Date.now()}.json`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const rollback = async () => {
    const pass = prompt(t.storage_rollback_pass || '🔒 كلمة مرور المدير لاسترجاع بيانات ما قبل التحديث:');
    if (pass === null) return;
    if (!(window as any).__matjariValidateAdminPass?.(pass)) { setMsg(t.wrong_password || 'كلمة المرور خاطئة'); return; }
    if (!window.confirm(t.storage_rollback_confirm || '⚠️ ستُستبدل البيانات الحالية ببيانات ما قبل التحديث إلى 2.9.8. كل ما سُجّل بعد التحديث سيُفقد. متابعة؟')) return;
    setBusy(true);
    const ok = await restoreMigrationBackup();
    setBusy(false);
    if (ok) window.location.reload();
    else setMsg(t.storage_rollback_failed || 'تعذّر الاسترجاع');
  };

  const date = info.migratedAt ? new Date(info.migratedAt).toLocaleString('ar-MA') : '—';

  return (
    <section className="bg-white dark:bg-[#1e293b] p-4 sm:p-8 rounded-2xl sm:rounded-[2.5rem] border border-gray-100 dark:border-white/5 shadow-sm">
      <h2 className="text-lg font-black text-gray-800 dark:text-white flex items-center gap-3 justify-end opacity-80 mb-6">
        {t.storage || 'التخزين'} <Database size={20} className="text-primary" />
      </h2>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
        <div className="bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl text-center"
          title={info.mode === 'yjs'
            ? (t.storage_engine_tip || 'البيانات محفوظة في قاعدة IndexedDB بصيغة جاهزة للمزامنة بين الأجهزة، مع نسخة مرآة في التخزين القديم')
            : (t.storage_legacy_tip || 'تعذّر تفعيل التخزين الجديد؛ التطبيق يعمل بالتخزين القديم بلا أي فقدان')}>
          <p className="text-[10px] font-black text-gray-500 dark:text-gray-400 mb-1">{t.storage_engine || 'نوع التخزين'}</p>
          <p className={`font-black ${info.mode === 'yjs' ? 'text-green-600' : 'text-orange-500'}`}>
            {info.mode === 'yjs' ? (t.storage_new || 'جديد — جاهز للمزامنة') : (t.storage_old || 'قديم (احتياطي)')}
          </p>
          {info.error && <p className="text-[10px] text-orange-500 mt-1">{info.error}</p>}
        </div>
        <div className="bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl text-center">
          <p className="text-[10px] font-black text-gray-500 dark:text-gray-400 mb-1">{t.storage_migrated_at || 'تاريخ النقل'}</p>
          <p className="font-black text-gray-800 dark:text-white text-sm">{date}</p>
        </div>
      </div>

      {hasBackup && (
        <div className="grid grid-cols-2 gap-2">
          <button onClick={download}
            title={t.storage_download_tip || 'نسخة كاملة أُخذت تلقائياً قبل نقل البيانات — يمكن استيرادها من لوحة التحكم'}
            className="py-3 rounded-xl bg-emerald-500 text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
            <Download size={14} /> {t.storage_download_backup || 'نسخة ما قبل التحديث'}
          </button>
          <button onClick={rollback} disabled={busy}
            title={t.storage_rollback_tip || 'إرجاع البيانات كما كانت قبل التحديث إلى 2.9.8 (يتطلب كلمة مرور المدير)'}
            className="py-3 rounded-xl bg-orange-500 text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95 disabled:opacity-50">
            <RotateCcw size={14} /> {t.storage_rollback || 'استرجاع'}
          </button>
        </div>
      )}
      {msg && <p className="text-xs text-red-500 text-center mt-3">{msg}</p>}
    </section>
  );
};
