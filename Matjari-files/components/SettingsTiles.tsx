/**
 * SettingsTiles — v2.9.10
 * الإعدادات شبكة بطاقات (كما في GT-SALAT و GT-BMS): أيقونة Font Awesome في دائرة بلون القسم،
 * عنوان ووصف قصير. البطاقة تفتح قسمها وحده مع زر رجوع (وEsc، وزر الرجوع في أندرويد).
 */
import React, { useEffect, useRef, useState } from 'react';
import { APP_ICON_DATA_URL } from '../src/app-icon';
import { openExternalLink } from '../src/capacitor-bridge';
import { getNative } from '../src/sync/native-hub';

export interface Tile { id: string; title: string; sub: string; icon: string; color: string; adminOnly?: boolean }

/** ألوان كل قسم: [خلفية الدائرة، لون الأيقونة] */
const COLORS: Record<string, string> = {
  blue: 'bg-blue-500/15 text-blue-500', violet: 'bg-violet-500/15 text-violet-500', sky: 'bg-sky-500/15 text-sky-500',
  amber: 'bg-amber-500/15 text-amber-500', emerald: 'bg-emerald-500/15 text-emerald-500', yellow: 'bg-yellow-500/15 text-yellow-500',
  indigo: 'bg-indigo-500/15 text-indigo-500', red: 'bg-red-500/15 text-red-500', teal: 'bg-teal-500/15 text-teal-500',
  slate: 'bg-slate-500/15 text-slate-400', orange: 'bg-orange-500/15 text-orange-500', cyan: 'bg-cyan-500/15 text-cyan-500',
  lime: 'bg-lime-500/15 text-lime-600', pink: 'bg-pink-500/15 text-pink-500', gray: 'bg-gray-500/15 text-gray-400',
};

export const SETTINGS_TILES = (t: any): Tile[] => [
  { id: 'identity', title: t.store_identity || 'الهوية التجارية', sub: t.tile_identity || 'اسم المتجر، الشعار، بيانات الفاتورة', icon: 'fa-store', color: 'blue' },
  { id: 'language', title: t.tile_language_t || 'اللغة والمظهر', sub: t.tile_language || 'لغة الواجهة والفواتير، الوضع الداكن', icon: 'fa-language', color: 'violet' },
  { id: 'system', title: t.system_options || 'خيارات النظام', sub: t.tile_system || 'العملة، الضريبة، الطباعة، الكاميرا', icon: 'fa-sliders', color: 'sky' },
  { id: 'invoice', title: t.tile_invoice_t || 'تصميم الفواتير', sub: t.tile_invoice || 'ألوان المحرّر، حجم الورق، الشروط', icon: 'fa-file-invoice', color: 'amber' },
  { id: 'saletypes', title: t.tile_saletypes_t || 'أنواع البيع', sub: t.tile_saletypes || 'تجزئة، جملة، تقسيط، تعديل السعر', icon: 'fa-tags', color: 'emerald' },
  { id: 'zakat', title: t.tile_zakat_t || 'الزكاة', sub: t.tile_zakat || 'المذهب والتذكير بموعد الحول', icon: 'fa-star-and-crescent', color: 'yellow' },
  { id: 'staff', title: t.tile_staff_t || 'الطاقم والصلاحيات', sub: t.tile_staff || 'المستخدمون، كلمات المرور، مشرف المزامنة', icon: 'fa-users-gear', color: 'indigo' },
  { id: 'locks', title: t.delete_locks_short || 'أقفال الحماية', sub: t.tile_locks || 'كلمة المرور قبل الحذف والتعديل', icon: 'fa-lock', color: 'red' },
  { id: 'sync', title: t.sync || 'المزامنة', sub: t.tile_sync || 'المركز، الأجهزة، الانضمام بموافقة', icon: 'fa-arrows-rotate', color: 'teal' },
  { id: 'audit', title: t.audit_log || 'سجل العمليات', sub: t.tile_audit || 'من غيّر ماذا ومتى ومن أي جهاز', icon: 'fa-clock-rotate-left', color: 'slate' },
  { id: 'backup', title: t.tile_backup_t || 'النسخ الاحتياطية', sub: t.tile_backup || 'تلقائية ويدوية، الاسترجاع، السلة', icon: 'fa-box-archive', color: 'orange' },
  { id: 'storage', title: t.tile_storage_t || 'التخزين', sub: t.tile_storage || 'حالة قاعدة البيانات والمساحة', icon: 'fa-database', color: 'cyan' },
  { id: 'updates', title: t.updates || 'التحديثات', sub: t.tile_updates || 'التحقق والتنزيل والتثبيت', icon: 'fa-cloud-arrow-down', color: 'lime' },
  { id: 'share', title: t.tile_share_t || 'مشاركة التطبيق', sub: t.tile_share || 'أرسل متجري لصديق أو تاجر', icon: 'fa-share-nodes', color: 'pink' },
  { id: 'maintenance', title: t.maintenance_short || 'الصيانة', sub: t.tile_maintenance || 'إعادة تعيين النظام — عمليات خطرة', icon: 'fa-triangle-exclamation', color: 'red' },
  { id: 'about', title: t.tile_about_t || 'حول متجري', sub: t.tile_about || 'الإصدار، الترخيص، المصدر', icon: 'fa-circle-info', color: 'gray' },
];

/** الصفحة المفتوحة + Esc + زر الرجوع (أندرويد/المتصفح) يعود للشبكة */
/** beforeBack: يُستدعى قبل الرجوع للشبكة (مثلاً لسؤال المدير عن تغييرات غير محفوظة) */
export const useSettingsPage = (beforeBack?: () => Promise<void>): [string | null, (p: string | null) => void] => {
  const [page, setPageState] = useState<string | null>(null);
  const pageRef = useRef<string | null>(null);
  const guard = useRef(beforeBack); guard.current = beforeBack;
  useEffect(() => {
    const onPop = async () => { await guard.current?.(); pageRef.current = null; setPageState(null); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.fixed.inset-0')) void setPage(null);
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('keydown', onKey); };
  }, []);
  const setPage = async (p: string | null) => {
    if (!p && pageRef.current) await guard.current?.();
    // آثار التاريخ خارج دالة التحديث (React قد يستدعيها مرتين)
    const cur = pageRef.current;
    pageRef.current = p;
    if (p && !cur) history.pushState({ matjariSettings: p }, '');
    else if (!p && cur && history.state?.matjariSettings) history.back();
    setPageState(p);
    window.scrollTo({ top: 0 });
  };
  return [page, setPage];
};

export const SettingsGrid: React.FC<{ tiles: Tile[]; onOpen: (id: string) => void }> = ({ tiles, onOpen }) => (
  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3" dir="rtl">
    {tiles.map(c => (
      <button key={c.id} onClick={() => onOpen(c.id)}
        className="bg-white dark:bg-[#1e293b] rounded-2xl sm:rounded-3xl p-4 sm:p-5 text-center border border-gray-100 dark:border-white/5 shadow-sm hover:border-primary/40 hover:-translate-y-0.5 active:scale-95 transition-all">
        <div className={`w-12 h-12 sm:w-14 sm:h-14 mx-auto mb-3 rounded-full flex items-center justify-center text-xl sm:text-2xl ${COLORS[c.color] || COLORS.gray}`}>
          <i className={`fa-solid ${c.icon}`} aria-hidden="true" />
        </div>
        <p className="text-sm font-black text-gray-800 dark:text-white mb-1">{c.title}</p>
        <p className="text-[11px] text-gray-500 dark:text-gray-400 leading-relaxed">{c.sub}</p>
      </button>
    ))}
  </div>
);

export const SettingsPageHeader: React.FC<{ tile?: Tile; onBack: () => void; t: any }> = ({ tile, onBack, t }) => (
  <div className="flex items-center gap-3 bg-white dark:bg-[#1e293b] p-3 sm:p-4 rounded-2xl border border-gray-100 dark:border-white/5 shadow-sm" dir="rtl">
    <button onClick={onBack} title={t.back_to_settings || 'العودة إلى الإعدادات (Esc)'}
      className="px-4 py-2.5 rounded-xl bg-gray-100 dark:bg-white/5 text-gray-700 dark:text-gray-200 text-xs font-black flex items-center gap-2 active:scale-95">
      <i className="fa-solid fa-arrow-right" aria-hidden="true" /> {t.settings || 'الإعدادات'}
    </button>
    {tile && <>
      <span className={`w-9 h-9 rounded-full flex items-center justify-center ${COLORS[tile.color] || COLORS.gray}`}><i className={`fa-solid ${tile.icon}`} aria-hidden="true" /></span>
      <span className="text-base sm:text-lg font-black text-gray-800 dark:text-white">{tile.title}</span>
    </>}
  </div>
);

/** مشاركة التطبيق: نص بالروابط والوسوم (#GNUTUX أولاً) عبر المشاركة في أندرويد/المتصفح، أو النسخ */
const SHARE_TEXT = `متجري — نظام نقاط بيع عربي مجاني ومفتوح المصدر (أندرويد، لينكس، المتصفح)
يعمل دون إنترنت، مع المزامنة بين أجهزة المتجر.

الموقع: https://salehgnutux.github.io/matjari/
التنزيل: https://github.com/SalehGNUTUX/matjari/releases/latest

#GNUTUX #متجري #Matjari #برمجيات_حرة #FOSS`;

export const ShareAppSection: React.FC<{ t: any }> = ({ t }) => {
  const [msg, setMsg] = useState('');
  const share = async () => {
    try {
      const cap = (window as any).Capacitor;
      if (cap?.isNativePlatform?.()) {
        const { Share } = await import('@capacitor/share');
        await Share.share({ title: 'متجري', text: SHARE_TEXT, dialogTitle: t.tile_share_t || 'مشاركة التطبيق' });
        return;
      }
      if ((navigator as any).share) { await (navigator as any).share({ title: 'متجري', text: SHARE_TEXT }); return; }
      await navigator.clipboard.writeText(SHARE_TEXT);
      setMsg(t.copied || 'نُسخ النص — الصقه حيث تشاء');
    } catch (e: any) {
      if (!/cancel|abort/i.test(String(e?.message || e))) {
        try { await navigator.clipboard.writeText(SHARE_TEXT); setMsg(t.copied || 'نُسخ النص — الصقه حيث تشاء'); } catch {}
      }
    }
  };
  return (
    <section className="bg-white dark:bg-[#1e293b] p-4 sm:p-8 rounded-2xl sm:rounded-[2.5rem] border border-gray-100 dark:border-white/5 shadow-sm space-y-4" dir="rtl">
      <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed bg-gray-50 dark:bg-[#111827] dark:text-gray-200 rounded-2xl p-4 select-all">{SHARE_TEXT}</pre>
      <button onClick={share} className="w-full py-3 rounded-xl bg-pink-500 text-white text-sm font-black flex items-center justify-center gap-2 active:scale-95">
        <i className="fa-solid fa-share-nodes" aria-hidden="true" /> {t.share || 'مشاركة'}
      </button>
      {msg && <p className="text-xs text-center text-emerald-600 font-bold">{msg}</p>}
    </section>
  );
};

// ─── v2.9.10: صفحة «حول متجري» — الأيقونة، التعريف، المشاركة ───
const APP_VERSION = '2.9.10';
const SITE_URL = 'https://salehgnutux.github.io/matjari/';
const REPO_URL = 'https://github.com/SalehGNUTUX/matjari';

/** مشاركة نص المنشور: نافذة أندرويد ← Web Share ← الحافظة. تُرجع رسالة للمستخدم أو ''. */
const sharePost = async (t: any): Promise<string> => {
  const copy = async () => { try { await navigator.clipboard.writeText(SHARE_TEXT); return t.copied || 'نُسخ النص — الصقه حيث تشاء'; } catch { return ''; } };
  try {
    if ((window as any).Capacitor?.isNativePlatform?.()) {
      const { Share } = await import('@capacitor/share');
      await Share.share({ title: 'متجري', text: SHARE_TEXT, dialogTitle: t.share_post || 'مشاركة منشور' });
      return '';
    }
    if ((navigator as any).share) { await (navigator as any).share({ title: 'متجري', text: SHARE_TEXT }); return ''; }
    return await copy();
  } catch (e: any) {
    return /cancel|abort/i.test(String(e?.message || e)) ? '' : await copy();
  }
};

const FEATURES = [
  ['fa-cash-register', 'نقطة بيع سريعة'], ['fa-boxes-stacked', 'إدارة المخزون'], ['fa-file-invoice', 'فواتير مخصّصة'],
  ['fa-users', 'الزبائن والديون'], ['fa-truck', 'الموردون'], ['fa-star-and-crescent', 'حساب الزكاة'],
  ['fa-arrows-rotate', 'مزامنة الأجهزة'], ['fa-wifi', 'يعمل دون إنترنت'],
];

export const AboutSection: React.FC<{ t: any }> = ({ t }) => {
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const native = getNative();
  const canShareApk = !!native && typeof (native as any).shareApk === 'function';

  const shareApk = async () => {
    if (!native || busy) return;
    setBusy(true); setMsg('');
    try {
      const r = await native.shareApk({ title: t.share_app_file || 'مشاركة تطبيق متجري' });
      if (!r?.ok) setMsg((t.share_failed || 'تعذّرت المشاركة') + (r?.error ? ': ' + r.error : ''));
    } catch (e: any) { setMsg((t.share_failed || 'تعذّرت المشاركة') + ': ' + String(e?.message || e)); }
    setBusy(false);
  };

  const btn = 'w-full py-3 rounded-xl text-sm font-black flex items-center justify-center gap-2 active:scale-95 transition-all';
  return (
    <section className="bg-white dark:bg-[#1e293b] p-5 sm:p-8 rounded-2xl sm:rounded-[2.5rem] border border-gray-100 dark:border-white/5 shadow-sm space-y-6" dir="rtl">
      <div className="flex flex-col items-center text-center gap-2">
        <img src={APP_ICON_DATA_URL} alt="متجري" className="w-24 h-24 rounded-3xl shadow-lg" />
        <h2 className="text-2xl font-black text-gray-800 dark:text-white">متجري <span className="text-primary">MATJARI</span></h2>
        <span className="text-[11px] font-black px-3 py-1 rounded-full bg-primary/10 text-primary">v{APP_VERSION}</span>
        <p className="text-sm text-gray-600 dark:text-gray-300 leading-relaxed max-w-md mt-1">
          {t.about_desc || 'نظام نقاط بيع عربي مجاني ومفتوح المصدر للمحلات والمتاجر الصغيرة: بيع، مخزون، فواتير، زبائن وديون، موردون وزكاة — يعمل على أندرويد ولينكس والمتصفح، دون إنترنت، مع مزامنة آمنة بين أجهزة المتجر.'}
        </p>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {FEATURES.map(([icon, label]) => (
          <div key={icon} className="flex flex-col items-center gap-1 p-3 rounded-xl bg-gray-50 dark:bg-[#111827]">
            <i className={`fa-solid ${icon} text-primary`} aria-hidden="true" />
            <span className="text-[11px] font-bold text-gray-700 dark:text-gray-200 text-center">{label}</span>
          </div>
        ))}
      </div>

      <div className="space-y-2">
        {canShareApk && (
          <button onClick={shareApk} disabled={busy} className={`${btn} bg-emerald-600 text-white disabled:opacity-60`}>
            <i className={`fa-solid ${busy ? 'fa-spinner fa-spin' : 'fa-mobile-screen-button'}`} aria-hidden="true" />
            {t.share_app_file || 'مشاركة التطبيق (ملف APK)'}
          </button>
        )}
        <button onClick={async () => setMsg(await sharePost(t))} className={`${btn} bg-pink-500 text-white`}>
          <i className="fa-solid fa-share-nodes" aria-hidden="true" /> {t.share_post || 'مشاركة رابط البرنامج كمنشور'}
        </button>
        {canShareApk && (
          <p className="text-[10px] text-gray-400 text-center">{t.share_apk_hint || 'ملف APK يُرسل عبر البلوتوث أو Quick Share أو أي تطبيق مراسلة، ويُثبَّت على هاتف آخر دون إنترنت.'}</p>
        )}
        {msg && <p className="text-xs text-center text-emerald-600 font-bold">{msg}</p>}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => openExternalLink(SITE_URL)} className={`${btn} bg-gray-100 dark:bg-[#111827] text-gray-700 dark:text-gray-200`}>
          <i className="fa-solid fa-globe" aria-hidden="true" /> {t.website || 'الموقع'}
        </button>
        <button onClick={() => openExternalLink(REPO_URL)} className={`${btn} bg-gray-100 dark:bg-[#111827] text-gray-700 dark:text-gray-200`}>
          <i className="fa-brands fa-github" aria-hidden="true" /> {t.source_code || 'الشيفرة المصدرية'}
        </button>
      </div>

      <div className="pt-4 border-t border-gray-100 dark:border-white/5 flex flex-col items-center gap-1 text-center">
        <span className="text-[11px] font-black text-gray-500 dark:text-gray-400"><i className="fa-solid fa-scale-balanced me-1" aria-hidden="true" />GNU GPL v3.0 — {t.free_software || 'برمجية حرّة'}</span>
        <button onClick={() => openExternalLink('https://github.com/SalehGNUTUX')} className="text-[11px] font-bold text-gray-400 hover:text-primary">
          <i className="fa-solid fa-heart text-red-400 me-1" aria-hidden="true" />{t.built_with_passion || 'مبني بشغف لتجار العالم العربي'} — SalehGNUTUX
        </button>
      </div>
    </section>
  );
};
