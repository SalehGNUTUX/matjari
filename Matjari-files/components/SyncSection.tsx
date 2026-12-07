/**
 * SyncSection — v2.9.8 / v2.9.9
 * المزامنة عبر الشبكة المحلية: إنشاء مجموعة (هذا الجهاز مركز — لينكس أو أندرويد)، الانضمام برمز QR
 * أو كتابةً أو بالبحث في الشبكة / البلوتوث، حالة الاتصال والأجهزة المتصلة.
 */
import React, { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Wifi, WifiOff, QrCode, Keyboard, Server, LogOut, RefreshCw, Copy, Monitor, Smartphone, Globe, Ban, Search, Loader2, Bluetooth } from 'lucide-react';
import { BarcodeScanner } from './BarcodeScanner';
import { getStoreInfo, prepareJoin } from '../src/store/yjs-store';
import {
  onSyncStatus, SyncStatus, loadSyncConfig, createHub, leaveGroup, startSync, configureMember,
  decodePairing, currentPairing, formatKeyCode, isHubCapable, isValidKeyCode, normalizeHost,
  getDeviceName, setDeviceName, detectPlatform, PairingInfo, DEFAULT_SYNC_PORT,
  listDevices, onDevicesChange, revokeDevice, getDeviceId,
  discoverHubs, requestPairing, canDiscover, FoundHub,
  discoverBtHubs, canUseBluetooth, openBtSettings, enableHubBluetooth,
  getSyncModes, setDeviceSyncMode, onModesChange, modeOf, SyncMode,
  currentJoinCode, decodeJoin, requestPairingJoin, hubFingerprint, onStrangers, dismissStranger, approveDevice, JoinInfo,
} from '../src/sync/lan-sync';
import { askAdminPassword, askSyncManager, canManageSync, askConfirm } from './PasswordDialog';
import { SyncJournalPanel } from './SyncJournalPanel';

interface Props { t: any; storeName?: string }

const askAdmin = (t: any): Promise<boolean> => askAdminPassword(t.sync_admin_pass || '🔒 كلمة مرور المدير:');

const PlatformIcon = ({ p }: { p: string }) =>
  p === 'android' ? <Smartphone size={14} /> : p === 'web' ? <Globe size={14} /> : <Monitor size={14} />;

export const SyncSection: React.FC<Props> = ({ t, storeName }) => {
  const [st, setSt] = useState<SyncStatus | null>(null);
  const [cfg, setCfg] = useState(loadSyncConfig());
  const [scan, setScan] = useState(false);
  const [manual, setManual] = useState(false);
  const [host, setHost] = useState('');
  const [code, setCode] = useState('');
  const [err, setErr] = useState('');
  const [name, setName] = useState(getDeviceName());
  const yjsOK = getStoreInfo().mode === 'yjs';
  // الاكتشاف التلقائي
  const [finding, setFinding] = useState(false);
  const [found, setFound] = useState<FoundHub[] | null>(null);
  const [progress, setProgress] = useState(0);
  const [waitCode, setWaitCode] = useState('');
  const [abort] = useState<{ aborted: boolean; cancel?: () => void }>({ aborted: false });

  const startFind = async () => {
    setErr(''); setFound([]); setFinding(true); setProgress(0); abort.aborted = false;
    await discoverHubs({
      onFound: h => setFound(l => [...(l || []), h]),
      onProgress: (d, n) => setProgress(Math.round(d * 100 / n)),
      signal: abort,
    });
    setFinding(false);
  };
  const [btHint, setBtHint] = useState(false);
  const startBtFind = async () => {
    setErr(''); setBtHint(false); setFound([]); setFinding(true); setProgress(0); abort.aborted = false;
    const r = await discoverBtHubs({
      onFound: h => setFound(l => [...(l || []), h]),
      onProgress: (d, n) => setProgress(Math.round(d * 100 / n)),
      signal: abort,
    });
    setFinding(false);
    if (r.error) {
      setFound(null);
      setErr(({ denied: 'لم يُمنح إذن البلوتوث', off: 'شغّل البلوتوث ثم أعد المحاولة', unsupported: 'البلوتوث غير متاح على هذا الجهاز',
        none: 'لا أجهزة مقترنة. اقرن هذا الهاتف بهاتف المركز من إعدادات البلوتوث أولاً' } as any)[r.error]);
      if (r.error === 'none') setBtHint(true);
    } else if (!r.hubs.length) setBtHint(true);
  };
  const stopFind = () => { abort.aborted = true; abort.cancel?.(); setFinding(false); setFound(null); setWaitCode(''); };

  /** QR أو رمز مكتوب ⇒ طلب انضمام يوافق عليه المدير على المركز (لا انضمام مباشر بالمفتاح) */
  const askJoinCode = async (j: JoinInfo) => {
    setScan(false); setManual(false); setErr(''); abort.aborted = false;
    setFound([]); setWaitCode('…');
    const r = await requestPairingJoin(j, code => setWaitCode(code), abort);
    setWaitCode('');
    if (r.ok === false) {
      setFound(null);
      if (r.reason === 'cancelled') return;
      setErr(({ rejected: 'رفض المركز الطلب', 'no-hub': 'المركز لا يستقبل الطلبات الآن (افتح التطبيق عليه)', busy: 'طلبات كثيرة معلّقة على المركز — أعد المحاولة',
        bad: 'المركز الذي أجاب ليس صاحب هذا الرمز' } as any)[r.reason] || 'تعذّر الوصول إلى المركز — تأكّد أن الجهازين في نفس الشبكة');
      return;
    }
    join(r.pairing);
  };

  const askJoin = async (h: FoundHub) => {
    abort.aborted = true; setFinding(false); setErr('');
    setWaitCode('…');
    const r = await requestPairing(h.host, code => setWaitCode(code), abort);
    setWaitCode('');
    if (r.ok === false) {
      if (r.reason === 'cancelled') return;
      setErr(({ rejected: 'رفض المركز الطلب', 'no-hub': 'المركز لا يستقبل الطلبات الآن (افتح التطبيق عليه)', busy: 'طلبات كثيرة معلّقة على المركز — أعد المحاولة' } as any)[r.reason]
        || 'تعذّر الاتصال بالمركز');
      return;
    }
    join(r.pairing);
  };

  useEffect(() => onSyncStatus(setSt), []);
  const [devices, setDevices] = useState(listDevices());
  useEffect(() => { setDevices(listDevices()); return onDevicesChange(() => setDevices(listDevices())); }, [cfg]);
  const [modes, setModes] = useState(getSyncModes());
  useEffect(() => { setModes(getSyncModes()); return onModesChange(() => setModes(getSyncModes())); }, [cfg]);
  const manager = canManageSync();
  const changeMode = async (id: string, m: SyncMode) => {
    if (!(await askSyncManager())) { setModes(getSyncModes()); return; }
    setDeviceSyncMode(id, m);
  };
  const MODE_LABEL: Record<SyncMode, string> = {
    both: t.sync_mode_both || 'يرسل ويستقبل', send: t.sync_mode_send || 'يرسل فقط', receive: t.sync_mode_receive || 'يستقبل فقط',
  };

  const revoke = async (id: string, name: string) => {
    if (!await askConfirm(t.sync_revoke_confirm ||
      `سحب صلاحية «${name}»؟\nيتوقف عن المزامنة فوراً ويتغيّر مفتاح المجموعة؛ باقي الأجهزة تستلم المفتاح الجديد تلقائياً.\nالبيانات الموجودة عليه حالياً تبقى عليه.`)) return;
    if (!(await askSyncManager())) return;
    await revokeDevice(id);
    refresh();
  };

  const refresh = () => setCfg(loadSyncConfig());

  const create = async () => {
    if (!(await askAdmin(t))) return;
    await createHub(storeName || 'متجري');
    refresh();
  };

  const join = async (p: PairingInfo) => {
    setErr('');
    if (!p.hosts.length) { setErr('عنوان الجهاز المركز مفقود'); return; }
    if (!await askConfirm(t.sync_join_confirm ||
      `ستُستبدل بيانات هذا الجهاز ببيانات المجموعة «${p.groupName || ''}».\nبياناته الحالية تُحفظ في نسخة احتياطية ويمكن استرجاعها بالإلغاء.\nمتابعة؟`)) return;
    if (!(await askAdmin(t))) return;
    configureMember(p);
    await prepareJoin();
    window.location.reload();
  };

  const onScanned = (text: string) => {
    const j = decodeJoin(text);
    if (!j) { setErr(t.sync_bad_qr || 'هذا ليس رمز انضمام متجري'); return; }
    askJoinCode(j);
  };

  const joinManual = () => {
    // عنوان المركز (192.168.1.5) أو رمز الانضمام الملصوق ⇒ طلب انضمام بموافقة المدير
    const j = decodeJoin(host);
    if (!j) { setErr(t.sync_bad_host || 'اكتب عنوان المركز كما يظهر عنده (مثل 192.168.1.5)'); return; }
    askJoinCode(j);
  };

  const leave = async () => {
    const msg = cfg?.role === 'hub'
      ? (t.sync_leave_hub || 'إيقاف المركز سيقطع اتصال كل الأجهزة. البيانات تبقى على كل جهاز. متابعة؟')
      : (t.sync_leave || 'مغادرة المجموعة؟ البيانات تبقى على هذا الجهاز لكن لن تتزامن.');
    if (!await askConfirm(msg)) return;
    await leaveGroup();
    refresh();
  };

  const pairing = cfg?.role === 'hub' ? currentPairing() : null;
  const joinCode = cfg?.role === 'hub' ? currentJoinCode() : null;
  const [strangers, setStrangers] = useState<Array<{ id: string; name: string; platform: string; at: number }>>([]);
  useEffect(() => onStrangers(setStrangers), []);
  const online = st?.state === 'online';
  const stateLabel: Record<string, string> = {
    off: 'متوقفة', starting: 'جارٍ التشغيل…', connecting: 'جارٍ الاتصال…',
    online: 'متصل', offline: 'غير متصل', error: 'خطأ',
  };

  return (
    <section className="bg-white dark:bg-[#1e293b] p-4 sm:p-8 rounded-2xl sm:rounded-[2.5rem] border border-gray-100 dark:border-white/5 shadow-sm">
      <h2 className="text-lg font-black text-gray-800 dark:text-white flex items-center gap-3 justify-end opacity-80 mb-6">
        {t.sync || 'المزامنة'} <Wifi size={20} className="text-primary" />
      </h2>

      {!yjsOK && (
        <p className="text-xs text-orange-500 text-center">{t.sync_needs_store || 'المزامنة تحتاج التخزين الجديد (انظر قسم التخزين).'}</p>
      )}

      {yjsOK && (
        <>
          {/* اسم الجهاز */}
          <div className="flex gap-2 mb-4 items-center">
            <input value={name} onChange={e => setName(e.target.value)} onBlur={() => { setDeviceName(name); if (cfg) startSync(); }}
              title={t.sync_device_name_tip || 'الاسم الذي يظهر لباقي الأجهزة'}
              className="flex-1 bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-2 text-sm font-bold dark:text-white" />
            <span className="text-[10px] font-black text-gray-500">{t.sync_device_name || 'اسم الجهاز'}</span>
          </div>

          {!cfg && !scan && !manual && found === null && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {isHubCapable() && (
                <button onClick={create}
                  title={t.sync_create_tip || (detectPlatform() === 'android'
                    ? 'هذا الهاتف يصبح المركز: باقي الأجهزة تتصل به عبر Wi-Fi أو البلوتوث. يبقى يعمل في الخلفية مع إشعار دائم.'
                    : 'هذا الجهاز يصبح المركز: باقي الأجهزة في نفس الشبكة تتصل به. يجب أن يبقى مفتوحاً أثناء العمل.')}
                  className="py-3 rounded-xl bg-primary text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
                  <Server size={14} /> {t.sync_create || 'إنشاء مجموعة'}
                </button>
              )}
              <button onClick={() => { setErr(''); setScan(true); }}
                title={t.sync_scan_tip || 'امسح رمز QR الظاهر على الجهاز المركز'}
                className="py-3 rounded-xl bg-emerald-500 text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
                <QrCode size={14} /> {t.sync_scan || 'انضمام بمسح QR'}
              </button>
              <button onClick={() => { setErr(''); setManual(true); }}
                title={t.sync_manual_tip || 'اكتب عنوان الجهاز المركز ورمز المفتاح الظاهرين عليه'}
                className="py-3 rounded-xl bg-gray-600 text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
                <Keyboard size={14} /> {t.sync_manual || 'انضمام بالرمز'}
              </button>
              {canUseBluetooth() && (
                <button onClick={startBtFind}
                  title={t.sync_find_bt_tip || 'البحث عن هاتف مركز بين الأجهزة المقترنة بالبلوتوث — بلا شبكة Wi-Fi'}
                  className="py-3 rounded-xl bg-blue-600 text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
                  <Bluetooth size={14} /> {t.sync_find_bt || 'البحث عبر البلوتوث'}
                </button>
              )}
              {canDiscover() && (
                <button onClick={startFind}
                  title={t.sync_find_tip || 'البحث عن جهاز مركز في نفس الشبكة وطلب الانضمام إليه — يوافق المدير على المركز، دون كتابة رموز'}
                  className="py-3 rounded-xl bg-violet-600 text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
                  <Search size={14} /> {t.sync_find || 'البحث في الشبكة'}
                </button>
              )}
            </div>
          )}

          {!cfg && found !== null && (
            <div className="bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl space-y-2">
              {waitCode ? (
                <div className="text-center space-y-2 dark:text-white">
                  <Loader2 size={20} className="animate-spin mx-auto text-primary" />
                  <p className="text-xs font-black">{t.sync_wait_approval || 'بانتظار موافقة المدير على الجهاز المركز'}</p>
                  {waitCode !== '…' && <>
                    <p className="text-[10px] text-gray-500">{t.sync_wait_code || 'تأكّد أن هذا الرمز نفسه ظاهر على المركز'}</p>
                    <p dir="ltr" className="font-mono text-3xl font-black tracking-[0.3em] text-primary">{waitCode}</p>
                  </>}
                </div>
              ) : (
                <>
                  <p className="text-[10px] font-black text-gray-500 text-center flex items-center justify-center gap-2">
                    {finding && <Loader2 size={12} className="animate-spin" />}
                    {finding ? <>{t.sync_finding || 'جارٍ البحث…'} <bdi dir="ltr">{progress}%</bdi></> : (found.length ? (t.sync_found || 'المراكز الموجودة') : (t.sync_none_found || 'لم يُعثر على مركز. تأكّد أن الجهازين في نفس الشبكة وأن المركز يعمل، أو انضم بالرمز.'))}
                  </p>
                  {found.map(h => (
                    <button key={h.host} onClick={() => askJoin(h)} disabled={!h.pairing}
                      title={h.pairing ? (t.sync_ask_join_tip || 'يُرسَل طلب إلى المركز؛ يوافق المدير عليه هناك') : (t.sync_hub_closed || 'التطبيق على المركز غير مفتوح')}
                      className="w-full flex items-center gap-2 bg-white dark:bg-[#1e293b] rounded-xl px-3 py-2 text-xs dark:text-white disabled:opacity-50">
                      {h.host.startsWith('bt:') ? <Bluetooth size={14} className="text-blue-500" /> : <Server size={14} className="text-primary" />}
                      <span className="font-black">{h.name || (t.sync_group || 'المجموعة')}</span>
                      <bdi dir="ltr" className="font-mono text-[10px] text-gray-500">{h.host.startsWith('bt:') ? (t.sync_via_bt || 'بلوتوث') : h.host.replace(`:${DEFAULT_SYNC_PORT}`, '')}</bdi>
                      <span className="flex-1" />
                      <span className="text-[10px] font-black text-primary">{t.sync_ask_join || 'طلب الانضمام'}</span>
                    </button>
                  ))}
                </>
              )}
              <button onClick={stopFind} className="w-full py-2 rounded-xl bg-gray-200 dark:bg-gray-700 dark:text-white text-xs font-black">{t.cancel || 'إلغاء'}</button>
            </div>
          )}

          {manual && !cfg && (
            <div className="space-y-2">
              <p className="text-[11px] text-gray-500 text-center">{t.sync_manual_hint || 'اكتب رمز الانضمام (عنوان المركز) الظاهر على المركز. يصل طلبك إليه ويوافق عليه المدير.'}</p>
              <input dir="ltr" value={host} onChange={e => setHost(e.target.value)} placeholder="192.168.1.5"
                onKeyDown={e => { if (e.key === 'Enter') joinManual(); }}
                title={t.sync_host_tip || 'رمز الانضمام كما يظهر على المركز'}
                className="w-full bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-3 text-lg text-center font-mono dark:text-white" />
              <div className="grid grid-cols-2 gap-2">
                <button onClick={joinManual} className="py-3 rounded-xl bg-primary text-white text-xs font-black">{t.sync_join || 'انضمام'}</button>
                <button onClick={() => setManual(false)} className="py-3 rounded-xl bg-gray-200 dark:bg-gray-700 dark:text-white text-xs font-black">{t.cancel || 'إلغاء'}</button>
              </div>
            </div>
          )}

          {scan && (
            <BarcodeScanner t={t} title={t.sync_scan || 'انضمام بمسح QR'} hint={t.sync_scan_hint || 'وجّه الكاميرا نحو رمز QR في شاشة الجهاز المركز'}
              onScan={onScanned} onClose={() => setScan(false)} />
          )}

          {cfg && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                <div className="bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl text-center" title={st?.error || ''}>
                  <p className="text-[10px] font-black text-gray-500 dark:text-gray-400 mb-1">{storeName || cfg.groupName || (t.sync_group || 'المجموعة')} — {cfg.role === 'hub' ? (t.sync_hub || 'هذا الجهاز مركز') : (t.sync_member || 'عضو')}</p>
                  <p className={`font-black flex items-center justify-center gap-2 ${online ? 'text-green-600' : st?.state === 'error' ? 'text-red-500' : 'text-orange-500'}`}>
                    {online ? <Wifi size={16} /> : <WifiOff size={16} />} {stateLabel[st?.state || 'off']}
                  </p>
                  {st?.error && st.state !== 'online' && <p className="text-[10px] text-orange-500 mt-1">{st.error}</p>}
                  {st?.lastSyncAt && <p className="text-[10px] text-gray-500 mt-1">{t.sync_last || 'آخر استلام'}: {new Date(st.lastSyncAt).toLocaleTimeString('ar-MA')}</p>}
                </div>
                <div className="bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl">
                  <p className="text-[10px] font-black text-gray-500 dark:text-gray-400 mb-2 text-center">{t.sync_devices || 'الأجهزة المتصلة'} ({(st?.peers.length || 0) + 1})</p>
                  <ul className="space-y-1 text-xs font-bold dark:text-white">
                    <li className="flex items-center gap-2 justify-end">{getDeviceName()} <span className="text-[10px] text-gray-500">({t.sync_this || 'هذا الجهاز'})</span> <PlatformIcon p={detectPlatform()} /></li>
                    {st?.peers.map(p => (
                      <li key={p.id} className="flex items-center gap-2 justify-end">{p.name} {p.role === 'hub' && <span className="text-[10px] text-primary">({t.sync_hub_short || 'مركز'})</span>} <PlatformIcon p={p.platform} /></li>
                    ))}
                  </ul>
                </div>
              </div>

              {cfg.role === 'hub' && strangers.map(x => (
                <div key={x.id} className="flex items-center gap-2 flex-wrap bg-red-50 dark:bg-red-500/10 rounded-xl p-3 mb-3 text-xs dark:text-white">
                  <Ban size={14} className="text-red-500" />
                  <span className="font-black">{t.sync_stranger || 'جهاز غير معتمد يحاول الاتصال'}: {x.name || x.id.slice(0, 6)}</span>
                  <span className="text-[10px] text-gray-500">{t.sync_stranger_note || 'بياناته مرفوضة'}</span>
                  <span className="flex-1" />
                  {manager && <>
                    <button onClick={async () => { if (await askSyncManager()) { approveDevice(x.id, x.name); dismissStranger(x.id); } }} className="px-2 py-1 rounded-lg bg-emerald-600 text-white text-[10px] font-black">{t.sync_approve || 'اعتماد'}</button>
                    <button onClick={async () => { if (await askSyncManager()) { await revokeDevice(x.id); dismissStranger(x.id); refresh(); } }} className="px-2 py-1 rounded-lg bg-red-500 text-white text-[10px] font-black">{t.sync_revoke || 'سحب الصلاحية'}</button>
                  </>}
                </div>
              ))}

              {modeOf(getDeviceId()) !== 'both' && (
                <p className="text-[11px] font-black text-center text-orange-600 bg-orange-50 dark:bg-orange-500/10 rounded-xl p-2 mb-4">
                  {modeOf(getDeviceId()) === 'receive'
                    ? (t.sync_self_receive || 'هذا الجهاز «يستقبل فقط»: تعديلاته تبقى عليه ولا تصل لباقي الأجهزة.')
                    : (t.sync_self_send || 'هذا الجهاز «يرسل فقط»: لا تصله تعديلات باقي الأجهزة.')}
                </p>
              )}

              {cfg.role === 'hub' && pairing && (
                <div className="flex flex-col sm:flex-row-reverse gap-4 items-center bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl mb-4">
                  <div className="bg-white p-2 rounded-xl" title={t.sync_qr_tip || 'امسحه من الجهاز الذي تريد ربطه: الإعدادات ← المزامنة ← انضمام بمسح QR'}>
                    <QRCodeSVG value={joinCode || ''} size={168} level="M" />
                  </div>
                  <div className="flex-1 text-xs space-y-2 dark:text-white w-full">
                    <p className="font-black text-gray-500 text-[10px]">{t.sync_manual_info || 'رمز الانضمام (للأجهزة بلا كاميرا)'}</p>
                    <p dir="ltr" className="font-mono text-xl font-black tracking-wide break-all">{st?.hub?.addresses.map(x => st.hub!.port === DEFAULT_SYNC_PORT ? x : `${x}:${st.hub!.port}`).join('  ·  ') || '—'}</p>
                    <p className="text-[10px] text-gray-500" title={t.sync_fp_tip || 'بصمة هذا المركز — للتأكد أن الجهاز الجديد يتصل بالمركز الصحيح'}>
                      {t.sync_fp || 'بصمة المركز'}: <bdi dir="ltr" className="font-mono font-black">{hubFingerprint()}</bdi></p>
                    <p className="text-[10px] text-emerald-600 font-black">{t.sync_approval_note || 'كل جهاز يطلب الانضمام ينتظر موافقتك هنا — الرمز لا يكفي وحده.'}</p>
                    <button onClick={() => joinCode && navigator.clipboard?.writeText(joinCode)}
                      className="text-[10px] font-black text-primary flex items-center gap-1"><Copy size={12} /> {t.sync_copy || 'نسخ رمز الانضمام'}</button>
                    {cfg.role === 'hub' && detectPlatform() === 'android' && (
                      st?.hub?.bt
                        ? <p className="text-[10px] text-blue-600 font-black flex items-center gap-1" title={t.sync_hub_bt_tip || 'الهواتف المقترنة بهذا الهاتف تستطيع الانضمام والمزامنة عبر البلوتوث دون Wi-Fi'}><Bluetooth size={12} /> {t.sync_hub_bt_on || 'يستقبل عبر البلوتوث أيضاً'}</p>
                        : <button onClick={() => enableHubBluetooth()} className="text-[10px] font-black text-blue-600 flex items-center gap-1"
                            title={t.sync_hub_bt_tip || 'الهواتف المقترنة بهذا الهاتف تستطيع الانضمام والمزامنة عبر البلوتوث دون Wi-Fi'}><Bluetooth size={12} /> {t.sync_hub_bt_enable || 'تفعيل الاستقبال عبر البلوتوث'}</button>
                    )}
                    {st?.hub && st.hub.addresses[0] && (
                      <p className="text-[10px] text-gray-500" title={t.sync_web_tip || 'أي متصفح في نفس الشبكة يفتح هذا العنوان ثم ينضم بالرمز — بلا تثبيت'}>
                        {t.sync_web || 'من متصفح'}: <bdi dir="ltr" className="font-mono">http://{st.hub.addresses[0]}:{st.hub.port}/</bdi>
                      </p>
                    )}
                  </div>
                </div>
              )}

              {devices.length > 0 && (
                <div className="bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl mb-4">
                  <p className="text-[10px] font-black text-gray-500 dark:text-gray-400 mb-2 text-center">{t.sync_all_devices || 'أجهزة المجموعة'}</p>
                  <ul className="space-y-1.5">
                    {devices.map(d => {
                      const live = d.id === getDeviceId() ? online : !!st?.peers.some(p => p.id === d.id);
                      return (
                        <li key={d.id} className={`flex items-center gap-2 text-xs dark:text-white ${d.revoked ? 'opacity-50' : ''}`}>
                          <span className="flex items-center gap-2 font-bold"><PlatformIcon p={d.platform} /> {d.name}
                            {d.role === 'hub' && <span className="text-[10px] text-primary">({t.sync_hub_short || 'مركز'})</span>}
                            {d.id === getDeviceId() && <span className="text-[10px] text-gray-500">({t.sync_this || 'هذا الجهاز'})</span>}
                          </span>
                          <span className="flex-1" />
                          <span className={`text-[10px] ${d.revoked ? 'text-red-500' : live ? 'text-green-600' : 'text-gray-500'}`}
                            title={d.revoked ? `${new Date(d.revoked.at).toLocaleString('ar-MA')} — ${d.revoked.by}` : ''}>
                            {d.revoked ? (t.sync_revoked || 'مسحوب') : live ? (t.sync_online || 'متصل الآن') : `${t.sync_last_seen || 'آخر ظهور'} ${new Date(d.lastSeen).toLocaleString('ar-MA', { dateStyle: 'short', timeStyle: 'short' })}`}
                          </span>
                          {!d.revoked && d.role !== 'hub' && (manager ? (
                            <select value={modes[d.id]?.m || 'both'} onChange={e => changeMode(d.id, e.target.value as SyncMode)}
                              title={(t.sync_mode_tip || 'ما يرسله هذا الجهاز ويستقبله') + (modes[d.id] ? ` — ${modes[d.id].by}` : '')}
                              className="bg-white dark:bg-[#1e293b] rounded-lg px-1.5 py-1 text-[10px] font-black dark:text-white">
                              {(['both', 'send', 'receive'] as SyncMode[]).map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
                            </select>
                          ) : (modes[d.id]?.m && modes[d.id].m !== 'both') && (
                            <span className="text-[10px] text-orange-600 font-black">{MODE_LABEL[modes[d.id].m]}</span>
                          ))}
                          {cfg.role === 'hub' && manager && !d.revoked && d.id !== getDeviceId() && (
                            <button onClick={() => revoke(d.id, d.name)} title={t.sync_revoke || 'سحب الصلاحية'}
                              className="p-1.5 rounded-lg bg-red-500 text-white"><Ban size={12} /></button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {manager && <SyncJournalPanel t={t} />}

              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => startSync()}
                  className="py-3 rounded-xl bg-sky-600 text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
                  <RefreshCw size={14} /> {t.sync_reconnect || 'إعادة الاتصال'}
                </button>
                <button onClick={leave}
                  className="py-3 rounded-xl bg-orange-500 text-white text-xs font-black flex items-center justify-center gap-2 active:scale-95">
                  <LogOut size={14} /> {cfg.role === 'hub' ? (t.sync_stop_hub || 'إيقاف المركز') : (t.sync_leave_btn || 'مغادرة')}
                </button>
              </div>
            </>
          )}

          {err && <p className="text-xs text-red-500 text-center mt-3">{err}</p>}
          {btHint && !cfg && (
            <button onClick={() => openBtSettings()} className="w-full mt-2 text-[11px] font-black text-blue-600 flex items-center justify-center gap-1"
              title={t.sync_bt_pair_tip || 'افتح إعدادات البلوتوث على الهاتفين واقرنهما، ثم ابحث من جديد. يجب أن يكون المركز هاتف أندرويد والتطبيق مفتوح عليه.'}>
              <Bluetooth size={12} /> {t.sync_bt_settings || 'إعدادات البلوتوث (اقتران الهاتفين)'}
            </button>
          )}
        </>
      )}
    </section>
  );
};
