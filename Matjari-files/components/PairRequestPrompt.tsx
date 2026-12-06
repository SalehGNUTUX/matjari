/**
 * PairRequestPrompt — v2.9.8
 * على الجهاز المركز: نافذة تظهر فوق أي شاشة عندما يطلب جهاز جديد الانضمام.
 * القبول يحتاج كلمة مرور المدير، ورمز التحقق يجب أن يطابق الظاهر على الجهاز الطالب.
 */
import React, { useEffect, useState } from 'react';
import { UserPlus, Monitor, Smartphone, Globe } from 'lucide-react';
import { onPairRequests, respondPairing, PairRequest } from '../src/sync/lan-sync';

const PlatformIcon = ({ p }: { p: string }) =>
  p === 'android' ? <Smartphone size={16} /> : p === 'web' ? <Globe size={16} /> : <Monitor size={16} />;

export const PairRequestPrompt: React.FC<{ t: any }> = ({ t }) => {
  const [reqs, setReqs] = useState<PairRequest[]>([]);
  useEffect(() => onPairRequests(setReqs), []);
  const r = reqs[0];
  if (!r) return null;

  const accept = () => {
    const pass = prompt(t.sync_admin_pass || '🔒 كلمة مرور المدير:');
    if (pass === null) return;
    if (!(window as any).__matjariValidateAdminPass?.(pass)) { alert(t.wrong_password || 'كلمة المرور خاطئة'); return; }
    respondPairing(r.cid, true);
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-black/50 flex items-center justify-center p-4" dir="rtl">
      <div className="bg-white dark:bg-[#1e293b] rounded-3xl p-6 w-full max-w-sm text-center space-y-3 shadow-2xl dark:text-white">
        <UserPlus size={32} className="mx-auto text-primary" />
        <p className="font-black">{t.sync_pair_title || 'جهاز يطلب الانضمام إلى المجموعة'}</p>
        <p className="flex items-center justify-center gap-2 text-sm font-bold"><PlatformIcon p={r.platform} /> {r.name || '—'}
          <bdi dir="ltr" className="font-mono text-[10px] text-gray-500">{r.addr}</bdi></p>
        <p className="text-[10px] text-gray-500">{t.sync_pair_check || 'وافق فقط إن كان الرمز نفسه ظاهراً على الجهاز الطالب'}</p>
        <p dir="ltr" className="font-mono text-3xl font-black tracking-[0.3em] text-primary">{r.code}</p>
        <div className="grid grid-cols-2 gap-2 pt-2">
          <button onClick={accept} className="py-3 rounded-xl bg-primary text-white text-xs font-black">{t.sync_pair_accept || 'قبول'}</button>
          <button onClick={() => respondPairing(r.cid, false)} className="py-3 rounded-xl bg-gray-200 dark:bg-gray-700 text-xs font-black">{t.sync_pair_reject || 'رفض'}</button>
        </div>
        {reqs.length > 1 && <p className="text-[10px] text-gray-500">+{reqs.length - 1} {t.sync_pair_more || 'طلبات أخرى'}</p>}
      </div>
    </div>
  );
};
