/**
 * JoinScreen — v2.9.8
 * يظهر بدل التطبيق أثناء انضمام الجهاز لمجموعة مزامنة: ينتظر وصول بيانات
 * المجموعة من الجهاز المركز، ثم يعيد التحميل. الإلغاء يُرجع بيانات الجهاز كما كانت.
 */
import React, { useEffect, useState } from 'react';
import { Loader2, RefreshCw, X } from 'lucide-react';
import { joinDataArrived, finishJoin, cancelJoin, getDoc } from '../src/store/yjs-store';
import { startSync, onSyncStatus, leaveGroup, SyncStatus, loadSyncConfig } from '../src/sync/lan-sync';

export const JoinScreen: React.FC = () => {
  const [st, setSt] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const cfg = loadSyncConfig();

  useEffect(() => {
    const off = onSyncStatus(setSt);
    startSync();
    // البيانات تصل كتحديث واحد كبير غالباً؛ ننتظر هدوءاً قصيراً بعد آخر تحديث
    let lastUpdate = 0;
    const doc = getDoc();
    const onUpd = () => { lastUpdate = Date.now(); };
    doc?.on('update', onUpd);
    const iv = setInterval(async () => {
      if (joinDataArrived() && Date.now() - lastUpdate > 1500) {
        clearInterval(iv);
        setBusy(true);
        await finishJoin();
        window.location.reload();
      }
    }, 500);
    return () => { off(); clearInterval(iv); doc?.off('update', onUpd); };
  }, []);

  const cancel = async () => {
    setBusy(true);
    await leaveGroup();
    await cancelJoin();
    window.location.reload();
  };

  const msg = !st ? '' :
    st.state === 'online' ? 'متصل — جارٍ استلام بيانات المجموعة…' :
    st.state === 'connecting' ? 'جارٍ الاتصال بالجهاز المركز…' :
    st.state === 'offline' ? 'الجهاز المركز غير متاح — تأكد أنه يعمل وأنكما على نفس الشبكة. إعادة المحاولة تلقائياً…' :
    st.error || '';

  return (
    <div dir="rtl" className="min-h-screen bg-[#0a0f1a] text-white flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-[#1e293b] rounded-3xl p-8 text-center shadow-2xl">
        <Loader2 size={40} className="mx-auto mb-4 animate-spin text-sky-400" />
        <h1 className="text-xl font-black mb-2">الانضمام إلى {cfg?.groupName || 'مجموعة المزامنة'}</h1>
        <p className="text-sm text-gray-300 mb-2">{msg}</p>
        {cfg?.hosts?.length ? <p className="text-[11px] text-gray-500 mb-6 font-mono" dir="ltr">{cfg.hosts.join(' · ')}</p> : null}
        <p className="text-[11px] text-gray-400 mb-6">بيانات هذا الجهاز السابقة محفوظة في نسخة احتياطية، والإلغاء يُرجعها.</p>
        <div className="grid grid-cols-2 gap-2">
          <button disabled={busy} onClick={() => startSync()}
            className="py-3 rounded-xl bg-sky-600 text-xs font-black flex items-center justify-center gap-2 disabled:opacity-50">
            <RefreshCw size={14} /> إعادة المحاولة
          </button>
          <button disabled={busy} onClick={cancel}
            className="py-3 rounded-xl bg-gray-600 text-xs font-black flex items-center justify-center gap-2 disabled:opacity-50">
            <X size={14} /> إلغاء
          </button>
        </div>
      </div>
    </div>
  );
};
