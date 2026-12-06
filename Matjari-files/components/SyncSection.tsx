/**
 * SyncSection — v2.9.8
 * المزامنة عبر الشبكة المحلية: إنشاء مجموعة (هذا الجهاز مركز)، الانضمام برمز QR
 * أو كتابةً، حالة الاتصال والأجهزة المتصلة.
 */
import React, { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Wifi, WifiOff, QrCode, Keyboard, Server, LogOut, RefreshCw, Copy, Monitor, Smartphone, Globe, Ban } from 'lucide-react';
import { BarcodeScanner } from './BarcodeScanner';
import { getStoreInfo, prepareJoin } from '../src/store/yjs-store';
import {
  onSyncStatus, SyncStatus, loadSyncConfig, createHub, leaveGroup, startSync, configureMember,
  decodePairing, currentPairing, formatKeyCode, isHubCapable, isValidKeyCode, normalizeHost,
  getDeviceName, setDeviceName, detectPlatform, PairingInfo, DEFAULT_SYNC_PORT,
  listDevices, onDevicesChange, revokeDevice, getDeviceId,
} from '../src/sync/lan-sync';

interface Props { t: any; storeName?: string }

const askAdmin = (t: any): boolean => {
  const pass = prompt(t.sync_admin_pass || '🔒 كلمة مرور المدير:');
  if (pass === null) return false;
  if (!(window as any).__matjariValidateAdminPass?.(pass)) { alert(t.wrong_password || 'كلمة المرور خاطئة'); return false; }
  return true;
};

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

  useEffect(() => onSyncStatus(setSt), []);
  const [devices, setDevices] = useState(listDevices());
  useEffect(() => { setDevices(listDevices()); return onDevicesChange(() => setDevices(listDevices())); }, [cfg]);

  const revoke = async (id: string, name: string) => {
    if (!window.confirm(t.sync_revoke_confirm ||
      `سحب صلاحية «${name}»؟\nيتوقف عن المزامنة فوراً ويتغيّر مفتاح المجموعة؛ باقي الأجهزة تستلم المفتاح الجديد تلقائياً.\nالبيانات الموجودة عليه حالياً تبقى عليه.`)) return;
    if (!askAdmin(t)) return;
    await revokeDevice(id);
    refresh();
  };

  const refresh = () => setCfg(loadSyncConfig());

  const create = async () => {
    if (!askAdmin(t)) return;
    await createHub(storeName || 'متجري');
    refresh();
  };

  const join = async (p: PairingInfo) => {
    setErr('');
    if (!p.hosts.length) { setErr('عنوان الجهاز المركز مفقود'); return; }
    if (!window.confirm(t.sync_join_confirm ||
      `ستُستبدل بيانات هذا الجهاز ببيانات المجموعة «${p.groupName || ''}».\nبياناته الحالية تُحفظ في نسخة احتياطية ويمكن استرجاعها بالإلغاء.\nمتابعة؟`)) return;
    if (!askAdmin(t)) return;
    configureMember(p);
    await prepareJoin();
    window.location.reload();
  };

  const onScanned = (text: string) => {
    const p = decodePairing(text);
    if (!p) { setErr(t.sync_bad_qr || 'هذا ليس رمز ربط متجري'); return; }
    join(p);
  };

  const joinManual = () => {
    // يقبل نص رمز الربط كاملاً (لصق) أو عنوان + رمز
    const pasted = decodePairing(code);
    if (pasted) { join(pasted); return; }
    if (!isValidKeyCode(code)) { setErr(t.sync_bad_code || 'رمز المفتاح غير صحيح (26 حرفاً)'); return; }
    const h = normalizeHost(host);
    if (!h) { setErr(t.sync_bad_host || 'اكتب عنوان الجهاز المركز'); return; }
    join({ key: code.toUpperCase().replace(/[\s-]/g, ''), hosts: [h] });
  };

  const leave = async () => {
    const msg = cfg?.role === 'hub'
      ? (t.sync_leave_hub || 'إيقاف المركز سيقطع اتصال كل الأجهزة. البيانات تبقى على كل جهاز. متابعة؟')
      : (t.sync_leave || 'مغادرة المجموعة؟ البيانات تبقى على هذا الجهاز لكن لن تتزامن.');
    if (!window.confirm(msg)) return;
    await leaveGroup();
    refresh();
  };

  const pairing = cfg?.role === 'hub' ? currentPairing() : null;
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

          {!cfg && !scan && !manual && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {isHubCapable() && (
                <button onClick={create}
                  title={t.sync_create_tip || 'هذا الجهاز يصبح المركز: باقي الأجهزة في نفس الشبكة تتصل به. يجب أن يبقى مفتوحاً أثناء العمل.'}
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
            </div>
          )}

          {manual && !cfg && (
            <div className="space-y-2">
              <input dir="ltr" value={host} onChange={e => setHost(e.target.value)} placeholder="192.168.1.5"
                title={t.sync_host_tip || 'عنوان الجهاز المركز كما يظهر عنده'}
                className="w-full bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-2 text-sm font-mono dark:text-white" />
              <input dir="ltr" value={code} onChange={e => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX"
                title={t.sync_code_tip || 'رمز المفتاح (أو الصق نص رمز الربط كاملاً)'}
                className="w-full bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-2 text-sm font-mono dark:text-white" />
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
                  <p className="text-[10px] font-black text-gray-500 dark:text-gray-400 mb-1">{cfg.groupName || (t.sync_group || 'المجموعة')} — {cfg.role === 'hub' ? (t.sync_hub || 'هذا الجهاز مركز') : (t.sync_member || 'عضو')}</p>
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

              {cfg.role === 'hub' && pairing && (
                <div className="flex flex-col sm:flex-row-reverse gap-4 items-center bg-gray-50 dark:bg-[#111827] p-4 rounded-2xl mb-4">
                  <div className="bg-white p-2 rounded-xl" title={t.sync_qr_tip || 'امسحه من الجهاز الذي تريد ربطه: الإعدادات ← المزامنة ← انضمام بمسح QR'}>
                    <QRCodeSVG value={pairing} size={168} level="M" />
                  </div>
                  <div className="flex-1 text-xs space-y-2 dark:text-white w-full">
                    <p className="font-black text-gray-500 text-[10px]">{t.sync_manual_info || 'للانضمام كتابةً'}</p>
                    <p dir="ltr" className="font-mono text-sm break-all">{st?.hub?.addresses.map(x => st.hub!.port === DEFAULT_SYNC_PORT ? x : `${x}:${st.hub!.port}`).join('  ·  ') || '—'}</p>
                    <p dir="ltr" className="font-mono text-sm font-black tracking-wider break-all">{formatKeyCode(cfg.key)}</p>
                    <button onClick={() => navigator.clipboard?.writeText(pairing)}
                      className="text-[10px] font-black text-primary flex items-center gap-1"><Copy size={12} /> {t.sync_copy || 'نسخ رمز الربط'}</button>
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
                          {cfg.role === 'hub' && !d.revoked && d.id !== getDeviceId() && (
                            <button onClick={() => revoke(d.id, d.name)} title={t.sync_revoke || 'سحب الصلاحية'}
                              className="p-1.5 rounded-lg bg-red-500 text-white"><Ban size={12} /></button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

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
        </>
      )}
    </section>
  );
};
