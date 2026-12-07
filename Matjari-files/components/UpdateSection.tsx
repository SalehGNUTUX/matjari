/**
 * UpdateSection — v2.9.10
 * التحديث من داخل التطبيق:
 *   • لينكس (Electron): updater.js — فحص ⇐ تنزيل يُستأنف ويُتحقّق ببصمته ⇐ تثبيت بنفس صيغة
 *     التثبيت (AppImage تستبدل نفسها، deb/rpm عبر مدير الحزم) ⇐ إعادة تشغيل.
 *   • أندرويد: نفس الفحص (عبر الطبقة الأصلية) ⇐ تنزيل الـAPK ⇐ شاشة التثبيت النظامية.
 *   • المتصفح: يكفي إعادة التحميل (عامل الخدمة) — يُعرض رابط الإصدارات فقط.
 */
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Download, RefreshCw, Loader2, CheckCircle2, ExternalLink, RotateCw, X } from 'lucide-react';
import { getNative } from '../src/sync/native-hub';

declare const __APP_VERSION__: string;
const REPO = 'SalehGNUTUX/matjari';
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const PRE_KEY = 'matjari_update_prerelease';
const LAST_KEY = 'matjari_update_last_check';

type Asset = { name: string; size: number; url: string; sha256?: string };
export interface UpdInfo { current: string; latest: string; available: boolean; url: string; notes: string; checked: boolean; channel?: string; asset: Asset | null; error?: string }

const eapi = () => (window as any).electronAPI;
export const updatePlatform = (): 'linux' | 'android' | 'web' => eapi()?.updateCheck ? 'linux' : getNative() ? 'android' : 'web';

// ── مقارنة النسخ (نفس قاعدة updater.js) ──
const parse = (s: string) => {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(String(s || ''));
  return m ? { num: [+m[1], +m[2], +(m[3] || 0)], pre: m[4] ? m[4].split('.') : [] } : null;
};
const newer = (tag: string, cur: string) => {
  const a = parse(tag), b = parse(cur);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a.num[i] !== b.num[i]) return a.num[i] > b.num[i];
  return false;
};

/** أندرويد: الفحص عبر الطبقة الأصلية (لا قيود CORS) */
const checkAndroid = async (allowPre: boolean): Promise<UpdInfo> => {
  const n = getNative()!;
  const current = (await n.appInfo().catch(() => ({} as any)))?.version || __APP_VERSION__;
  const base: UpdInfo = { current, latest: '', available: false, url: RELEASES_PAGE, notes: '', checked: false, asset: null, channel: 'apk' };
  try {
    const r = await n.fetchText({ url: `https://api.github.com/repos/${REPO}/releases?per_page=20` });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const list = (JSON.parse(r.text) as any[]).filter(x => !x.draft && (allowPre || !x.prerelease) && parse(x.tag_name));
    list.sort((x, y) => (newer(x.tag_name, y.tag_name) ? -1 : newer(y.tag_name, x.tag_name) ? 1 : 0));
    const rel = list[0];
    if (!rel) return { ...base, checked: true };
    const p = parse(rel.tag_name)!;
    const a = (rel.assets || []).find((x: any) => x.name.toLowerCase().endsWith('.apk'));
    let asset: Asset | null = a ? { name: a.name, size: a.size, url: a.browser_download_url } : null;
    const available = newer(rel.tag_name, current);
    if (asset && available) {
      const sums = (rel.assets || []).find((x: any) => x.name.toLowerCase() === 'sha256sums.txt');
      if (sums) try {
        const t = await n.fetchText({ url: sums.browser_download_url });
        const line = t.text.split('\n').find(l => l.trim().endsWith(asset!.name));
        const h = line && /^([0-9a-f]{64})/.exec(line.trim());
        if (h) asset = { ...asset, sha256: h[1] };
      } catch {}
    }
    return { ...base, checked: true, latest: p.num.join('.') + (p.pre.length ? `-${p.pre.join('.')}` : ''), available, url: rel.html_url || RELEASES_PAGE, notes: String(rel.body || '').slice(0, 4000), asset };
  } catch (e: any) {
    return { ...base, error: String(e?.message || e) };
  }
};

export const checkUpdate = async (): Promise<UpdInfo | null> => {
  const allowPre = localStorage.getItem(PRE_KEY) === '1';
  const plat = updatePlatform();
  const r: UpdInfo | null = plat === 'linux' ? await eapi().updateCheck({ allowPrerelease: allowPre })
    : plat === 'android' ? await checkAndroid(allowPre) : null;
  if (r?.checked) localStorage.setItem(LAST_KEY, String(Date.now()));
  return r;
};

const openUrl = (url: string) => {
  if (eapi()?.openExternal) eapi().openExternal(url);
  else if (getNative()) getNative()!.openUrl({ url });
  else window.open(url, '_blank', 'noopener');
};

const fmtMB = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

export const UpdateSection: React.FC<{ t: any }> = ({ t }) => {
  const plat = updatePlatform();
  const [info, setInfo] = useState<UpdInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [pre, setPre] = useState(localStorage.getItem(PRE_KEY) === '1');
  const [prog, setProg] = useState<{ received: number; total: number } | null>(null);
  const [file, setFile] = useState('');
  const [msg, setMsg] = useState('');
  const [manual, setManual] = useState<{ cmd?: string; file?: string } | null>(null);
  const [restart, setRestart] = useState(false);

  const check = async () => {
    setChecking(true); setMsg(''); setManual(null);
    const r = await checkUpdate();
    setInfo(r); setChecking(false);
    if (r && !r.checked) setMsg(t.update_check_failed || 'تعذّر الفحص — تأكّد من الاتصال بالإنترنت');
  };
  useEffect(() => { if (plat !== 'web') check(); }, []);

  const download = async () => {
    if (!info?.asset) return;
    setMsg(''); setProg({ received: 0, total: info.asset.size });
    let r: any;
    if (plat === 'linux') {
      const off = eapi().onUpdateProgress((p: any) => setProg({ received: p.received, total: p.total }));
      r = await eapi().updateDownload();
      off?.();
    } else {
      const n = getNative()!;
      const h = await n.addListener('updateProgress', e => setProg(e));
      r = await n.updateDownload({ url: info.asset.url, name: info.asset.name, size: info.asset.size, sha256: info.asset.sha256 });
      h.remove();
    }
    setProg(null);
    if (r?.ok) { setFile(r.file); install(r.file); }
    else if (!r?.cancelled) setMsg(`${t.update_download_failed || 'فشل التنزيل'}: ${r?.error || ''}`);
  };
  const cancel = () => (plat === 'linux' ? eapi().updateCancel() : getNative()?.updateCancel());

  const install = async (f = file) => {
    if (!f) return;
    if (plat === 'android') {
      const r = await getNative()!.updateInstall({ file: f });
      if (r.needsPermission) setMsg(t.update_need_perm || 'اسمح لمتجري بتثبيت التطبيقات من الشاشة التي فُتحت، ثم ارجع واضغط «تثبيت».');
      else if (!r.ok) setMsg(r.error || '');
      return;
    }
    setMsg(t.update_installing || 'جارٍ التثبيت… (قد يُطلب منك كلمة مرور النظام)');
    const r = await eapi().updateInstall(f);
    if (r.ok) { setMsg(''); setRestart(true); }
    else {
      setMsg(r.error === 'dev-build' ? (t.update_dev || 'نسخة تطوير — لا يُثبّت عليها') : `${t.update_install_failed || 'تعذّر التثبيت التلقائي'}${r.error && r.error !== 'not-writable' ? `: ${r.error}` : ''}`);
      setManual({ cmd: r.cmd, file: r.file });
    }
  };

  const pct = prog && prog.total ? Math.min(100, Math.round(prog.received * 100 / prog.total)) : 0;

  return (
    <section className="bg-white dark:bg-[#1e293b] p-4 sm:p-8 rounded-2xl sm:rounded-[2.5rem] border border-gray-100 dark:border-white/5 shadow-sm">
      <h2 className="text-lg font-black text-gray-800 dark:text-white flex items-center gap-3 justify-end opacity-80 mb-6">
        {t.updates || 'التحديثات'} <Download size={20} className="text-primary" />
      </h2>
      <div className="space-y-3 dark:text-white">
        <p className="text-xs text-center">
          {t.update_current || 'النسخة الحالية'}: <bdi dir="ltr" className="font-mono font-black">{info?.current || __APP_VERSION__}</bdi>
          {info?.channel && plat === 'linux' && <span className="text-[10px] text-gray-500"> · <bdi dir="ltr">{info.channel}</bdi></span>}
        </p>

        {plat === 'web' && (
          <p className="text-[11px] text-gray-500 text-center">{t.update_web || 'نسخة المتصفح تتحدّث تلقائياً عند إعادة تحميل الصفحة.'}</p>
        )}

        {plat !== 'web' && info?.checked && !info.available && (
          <p className="text-xs text-green-600 font-black flex items-center justify-center gap-1"><CheckCircle2 size={14} /> {t.update_latest || 'لديك أحدث نسخة'} {info.latest && <bdi dir="ltr">({info.latest})</bdi>}</p>
        )}

        {info?.available && (
          <div className="bg-gray-50 dark:bg-[#111827] rounded-2xl p-4 space-y-3">
            <p className="font-black text-sm text-center text-primary">{t.update_available || 'نسخة جديدة متاحة'}: <bdi dir="ltr">{info.latest}</bdi></p>
            {info.notes && <pre className="text-[11px] whitespace-pre-wrap max-h-48 overflow-y-auto text-gray-600 dark:text-gray-300 font-sans" dir="auto">{info.notes}</pre>}
            {!info.asset && (
              <p className="text-[11px] text-orange-600 text-center">{t.update_no_asset || 'لا توجد حزمة مناسبة لهذا الجهاز في الإصدار — نزّلها من صفحة الإصدارات.'}</p>
            )}
            {info.asset && !prog && !restart && (
              <button onClick={() => (file ? install() : download())}
                className="w-full py-3 rounded-xl bg-primary text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
                <Download size={14} /> {file ? (t.update_install || 'تثبيت') : `${t.update_download_install || 'تنزيل وتثبيت'} (${fmtMB(info.asset.size)})`}
              </button>
            )}
            {prog && (
              <div className="space-y-1">
                <div className="h-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden"><div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} /></div>
                <p className="text-[10px] text-center text-gray-500"><bdi dir="ltr">{pct}% · {fmtMB(prog.received)} / {fmtMB(prog.total)}</bdi></p>
                <button onClick={cancel} className="w-full py-2 rounded-xl bg-gray-200 dark:bg-gray-700 text-xs font-black">{t.cancel || 'إلغاء'}</button>
              </div>
            )}
            {restart && (
              <button onClick={() => eapi().updateRestart()} className="w-full py-3 rounded-xl bg-emerald-600 text-white text-xs font-black flex items-center justify-center gap-2">
                <RotateCw size={14} /> {t.update_restart || 'تمّ التثبيت — إعادة التشغيل الآن'}
              </button>
            )}
            {manual && (
              <div className="text-[11px] space-y-1">
                {manual.cmd && <p dir="ltr" className="font-mono bg-white dark:bg-[#1e293b] rounded-lg p-2 break-all select-all">{manual.cmd}</p>}
                {manual.file && <button onClick={() => eapi().updateReveal(manual.file)} className="text-primary font-black">{t.update_show_file || 'إظهار الحزمة المنزَّلة'}</button>}
              </div>
            )}
          </div>
        )}

        {msg && <p className="text-xs text-center text-orange-600 font-bold">{msg}</p>}

        <div className="flex items-center justify-between gap-2 flex-wrap">
          {plat !== 'web' && (
            <button onClick={check} disabled={checking || !!prog} className="px-4 py-2 rounded-xl bg-sky-600 text-white text-xs font-black flex items-center gap-2 disabled:opacity-50">
              {checking ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {t.update_check || 'التحقق من التحديثات'}
            </button>
          )}
          <button onClick={() => openUrl(info?.url || RELEASES_PAGE)} className="text-[11px] font-black text-primary flex items-center gap-1">
            <ExternalLink size={12} /> {t.update_releases || 'صفحة الإصدارات'}
          </button>
        </div>
        {plat !== 'web' && (
          <label className="flex items-center gap-2 text-[11px] text-gray-500 cursor-pointer justify-end"
            title={t.update_pre_tip || 'تشمل الإصدارات المعلَّمة «تجريبية» في صفحة الإصدارات'}>
            {t.update_pre || 'تضمين الإصدارات التجريبية'}
            <input type="checkbox" checked={pre} onChange={e => { setPre(e.target.checked); localStorage.setItem(PRE_KEY, e.target.checked ? '1' : '0'); }} className="accent-primary" />
          </label>
        )}
      </div>
    </section>
  );
};

/** فحص هادئ عند الإقلاع (مرة يومياً): إشعار صغير إن وُجدت نسخة أحدث */
export const startUpdateAutoCheck = (onOpen: () => void) => {
  if (updatePlatform() === 'web') return;
  const last = +(localStorage.getItem(LAST_KEY) || 0);
  if (Date.now() - last < 86400000) return;
  setTimeout(async () => {
    const r = await checkUpdate().catch(() => null);
    if (!r?.available) return;
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    const close = () => { root.unmount(); el.remove(); };
    root.render(
      <div dir="rtl" className="fixed bottom-20 sm:bottom-6 left-1/2 -translate-x-1/2 z-[9000] bg-white dark:bg-[#1e293b] dark:text-white shadow-2xl rounded-2xl px-4 py-3 flex items-center gap-3 text-xs border border-gray-100 dark:border-white/10">
        <Download size={16} className="text-primary" />
        <span className="font-black">نسخة جديدة من متجري: <bdi dir="ltr">{r.latest}</bdi></span>
        <button onClick={() => { close(); onOpen(); }} className="px-3 py-1.5 rounded-lg bg-primary text-white font-black">عرض</button>
        <button onClick={close} className="p-1 text-gray-500"><X size={14} /></button>
      </div>
    );
  }, 8000);
};
