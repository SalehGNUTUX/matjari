/**
 * lan-sync — v2.9.8 (المرحلة 2: المزامنة عبر الشبكة المحلية) + v2.9.9 (أندرويد مركزاً، بلوتوث)
 *
 * • جهاز «مركز» (تطبيق لينكس: sync-relay.js، أو أندرويد: android-native/ بنفس البروتوكول)
 *   يشغّل خادماً مرحّلاً على المنفذ 47800 (وأندرويد يستقبل أيضاً عبر البلوتوث).
 * • في أندرويد كل الاتصالات أصلية (native-hub.ts) ⇒ لا مشكلة محتوى مختلط، والبلوتوث ممكن.
 * • باقي الأجهزة (أندرويد، لينكس آخر، متصفح على http://IP:47800/) تتصل به.
 * • تشفير طرفي: AES-GCM بمفتاح 128-bit يُنقل فقط عبر رمز الربط (QR أو كتابةً).
 *   الخادم يرى رسائل مشفّرة واسم غرفة = بصمة المفتاح، لا أكثر.
 *   (تنفيذ JS خالص — @noble/ciphers — لأن crypto.subtle غير متاح على http://IP)
 * • مزامنة Y.js: عند الاتصال يرسل كل جهاز «متجه حالته» (state vector)،
 *   فيرد الآخرون بما ينقصه فقط، ثم تُرسل كل التعديلات الجديدة فور حدوثها.
 * • إدارة الأجهزة (المرحلة 5): لكل جهاز زوج مفاتيح X25519؛ سجلّ الأجهزة في
 *   Y.Map «devices» والمسحوبة في «revoked». سحب جهاز ⇒ المركز يولّد مفتاح
 *   مجموعة جديداً ويرسله لكل جهاز باقٍ مشفّراً بمفتاح مشترك (ECDH) لا يعرفه
 *   الجهاز المسحوب. المركز يبقى مستمعاً في الغرف القديمة ليسلّم المفتاح الجديد
 *   للأجهزة التي كانت غير متصلة لحظة التغيير.
 */
import * as Y from 'yjs';
import { gcm } from '@noble/ciphers/aes';
import { sha256 } from '@noble/hashes/sha256';
import { x25519 } from '@noble/curves/ed25519';
import { getDoc, LOCAL_ORIGIN, audit } from '../store/yjs-store';
import { getNative, openSocket, SockLike } from './native-hub';
import { SyncFrom, startJournal, noteBlocked } from './sync-journal';

export const SYNC_ORIGIN = Symbol('matjari-sync');
export const DEFAULT_SYNC_PORT = 47800;
const CFG_KEY = 'matjari_sync';
const DEVICE_ID_KEY = 'matjari_device_id';
const QR_PREFIX = 'MATJARI-SYNC';

// ─── أنواع الرسائل (داخل التشفير) ────────────────────────────
const MSG_SV = 0;        // متجه الحالة — «أرسلوا لي ما ينقصني» (ويُطلب الرد بمتجهكم)
const MSG_UPDATE = 1;    // تحديث Y.js
const MSG_PRESENCE = 2;  // { id, name, platform, role }
const MSG_SV_REPLY = 3;  // متجه حالة رداً على MSG_SV (لا يُطلب رد بمتجه)
const MSG_REKEY = 4;     // { epoch, env: { deviceId: base64(مفتاح جديد مشفّر لهذا الجهاز) } }
const MSG_UPDATE_FROM = 5; // v2.9.10: [طول المعرّف][معرّف الجهاز المرسِل][تحديث Y.js]
const MSG_MODES = 6;     // v2.9.10: صلاحيات المزامنة { deviceId: { m, at, by } } — تُقبل دائماً

// ─── الإعداد المحفوظ على هذا الجهاز ───────────────────────────
export type SyncRole = 'hub' | 'member';
export interface SyncConfig {
  role: SyncRole;
  /** رمز المفتاح (base32 — 26 حرفاً) */
  key: string;
  /** عناوين المركز host:port (للعضو) */
  hosts: string[];
  port: number;
  groupName?: string;
  pairedAt: number;
  /** مفتاح المركز العام (hex) — للتحقق من رسائل تغيير المفتاح */
  hubPub?: string;
  /** رقم جيل المفتاح (يزيد مع كل سحب جهاز) */
  epoch?: number;
  /** للمركز: مفاتيح سابقة يبقى مستمعاً فيها لتسليم المفتاح الجديد */
  oldKeys?: string[];
  /** سُحبت صلاحية هذا الجهاز */
  revoked?: boolean;
}

// ─── هوية الجهاز (X25519) ────────────────────────────────────
const IDENTITY_KEY = 'matjari_device_identity';
const toHex = (b: Uint8Array) => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string) => new Uint8Array((h.match(/../g) || []).map(x => parseInt(x, 16)));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export const getIdentity = (): { priv: Uint8Array; pub: string } => {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    if (raw) { const priv = fromHex(raw); if (priv.length === 32) return { priv, pub: toHex(x25519.getPublicKey(priv)) }; }
  } catch {}
  const priv = x25519.utils.randomPrivateKey();
  localStorage.setItem(IDENTITY_KEY, toHex(priv));
  return { priv, pub: toHex(x25519.getPublicKey(priv)) };
};
/** مفتاح مشترك بين جهازين (للمغلّفات فقط) */
const pairKey = (myPriv: Uint8Array, theirPubHex: string): Uint8Array =>
  sha256(new Uint8Array([...new TextEncoder().encode('matjari-env-v1:'), ...x25519.getSharedSecret(myPriv, fromHex(theirPubHex))])).slice(0, 16);

// ─── سجلّ الأجهزة (داخل Y.Doc — يُزامَن) ──────────────────────
export interface DeviceRecord { id: string; name: string; platform: string; role: string; pub: string; firstSeen: number; lastSeen: number; cids?: number[] }
export interface RevokedRecord { at: number; by: string; name: string }
export const listDevices = (): Array<DeviceRecord & { revoked?: RevokedRecord }> => {
  const doc = getDoc(); if (!doc) return [];
  const rv = doc.getMap<RevokedRecord>('revoked');
  const out: Array<DeviceRecord & { revoked?: RevokedRecord }> = [];
  doc.getMap<DeviceRecord>('devices').forEach(d => out.push({ ...d, revoked: rv.get(d.id) }));
  return out.sort((a, b) => b.lastSeen - a.lastSeen);
};
export const onDevicesChange = (fn: () => void) => {
  const doc = getDoc(); if (!doc) return () => {};
  const a = doc.getMap('devices'), b = doc.getMap('revoked'); const h = () => fn();
  a.observe(h); b.observe(h);
  return () => { a.unobserve(h); b.unobserve(h); };
};
const registerSelf = () => {
  const doc = getDoc(); if (!doc || !cfg) return;
  const m = doc.getMap<DeviceRecord>('devices');
  const id = getDeviceId(); const cur = m.get(id); const now = Date.now();
  // clientID لهذه الجلسة في Y.js ⇒ تُنسب السجلات لكاتبها حتى لو وصلت عبر جهاز آخر
  const cids = [doc.clientID, ...(cur?.cids || []).filter(c => c !== doc.clientID)].slice(0, 30);
  const next: DeviceRecord = { id, name: getDeviceName(), platform: detectPlatform(), role: cfg.role, pub: getIdentity().pub,
    firstSeen: cur?.firstSeen || now, lastSeen: now, cids };
  if (cur && cur.name === next.name && cur.platform === next.platform && cur.role === next.role && cur.pub === next.pub
    && cur.cids?.[0] === doc.clientID && now - cur.lastSeen < 3600000) return;
  doc.transact(() => m.set(id, next), LOCAL_ORIGIN);
}

// ─── الأجهزة المعتمدة (v2.9.10) ──────────────────────────────
// لا يتصل جهاز دون موافقة المدير: المركز يسجّل كل جهاز قبِله في Y.Map «approved».
// تحديثات جهاز غير معتمد تُرفض عند كل الأجهزة. (مجموعة أنشأها مركز أقدم ⇒ الخريطة فارغة ⇒ لا تقييد)
export interface ApprovedRecord { at: number; by: string; name: string }
const approvedMap = () => getDoc()?.getMap<ApprovedRecord>('approved');
export const isApproved = (id: string): boolean => {
  const m = approvedMap();
  return !m || m.size === 0 || m.has(id) || id === getDeviceId();
};
export const approveDevice = (id: string, name: string) => {
  const doc = getDoc(); if (!doc || !id) return;
  doc.transact(() => doc.getMap<ApprovedRecord>('approved').set(id, { at: Date.now(), by: getDeviceName(), name: name.slice(0, 40) }), LOCAL_ORIGIN);
};
/** المركز عند التشغيل: الأجهزة الموجودة قبل 2.9.10 تُعدّ معتمدة (انضمّت بموافقة أو برمز المدير) */
const migrateApproved = () => {
  const doc = getDoc(); const m = approvedMap(); if (!doc || !m) return;
  const rv = doc.getMap('revoked');
  doc.transact(() => {
    if (!m.has(getDeviceId())) m.set(getDeviceId(), { at: Date.now(), by: getDeviceName(), name: getDeviceName() });
    listDevices().forEach(d => { if (!m.has(d.id) && !rv.has(d.id)) m.set(d.id, { at: Date.now(), by: 'migration', name: d.name }); });
  }, LOCAL_ORIGIN);
};
/** أجهزة غير معتمدة ظهرت (على المركز) */
const strangers = new Map<string, { id: string; name: string; platform: string; at: number }>();
const strangerListeners = new Set<(l: Array<{ id: string; name: string; platform: string; at: number }>) => void>();
export const onStrangers = (fn: (l: Array<{ id: string; name: string; platform: string; at: number }>) => void) => {
  strangerListeners.add(fn); fn([...strangers.values()]); return () => { strangerListeners.delete(fn); };
};
const emitStrangers = () => strangerListeners.forEach(f => f([...strangers.values()]));
export const dismissStranger = (id: string) => { strangers.delete(id); emitStrangers(); };

// ─── صلاحيات المزامنة لكل جهاز (v2.9.10) ──────────────────────
/** both: يرسل ويستقبل (الافتراضي) · send: يرسل فقط · receive: يستقبل فقط */
export type SyncMode = 'both' | 'send' | 'receive';
export interface ModeRecord { m: SyncMode; at: number; by: string }
const MODES_KEY = 'matjari_sync_modes';
const modeListeners = new Set<() => void>();
export const onModesChange = (fn: () => void) => { modeListeners.add(fn); return () => { modeListeners.delete(fn); }; };
const readCache = (): Record<string, ModeRecord> => { try { return JSON.parse(localStorage.getItem(MODES_KEY) || '{}') || {}; } catch { return {}; } };
/** الأحدث لكل جهاز بين نسخة المستند (Y.Map «syncModes») وما وصل برسائل MSG_MODES */
export const getSyncModes = (): Record<string, ModeRecord> => {
  const out = readCache();
  getDoc()?.getMap<ModeRecord>('syncModes').forEach((r, id) => { if (r && (!out[id] || r.at > out[id].at)) out[id] = r; });
  return out;
};
/** المركز يرسل ويستقبل دائماً: نسخته ونسخه الاحتياطية وسجلّه هي الأكمل في المجموعة */
const isHubDevice = (id: string) => getDoc()?.getMap<DeviceRecord>('devices').get(id)?.role === 'hub';
export const modeOf = (id: string): SyncMode => isHubDevice(id) ? 'both' : (getSyncModes()[id]?.m || 'both');
const canSendDev = (id: string) => modeOf(id) !== 'receive';
const canRecvDev = (id: string) => modeOf(id) !== 'send';
const isMode = (m: any): m is SyncMode => m === 'both' || m === 'send' || m === 'receive';
/** دمج صلاحيات وصلت ⇒ true إن تغيّر شيء */
const mergeModes = (inc: Record<string, any>): boolean => {
  const cache = readCache(); const cur = getSyncModes(); let ch = false;
  for (const [id, r] of Object.entries(inc || {})) {
    if (!r || !isMode(r.m) || typeof r.at !== 'number') continue;
    if (!cur[id] || r.at > cur[id].at) { cache[id] = { m: r.m, at: r.at, by: String(r.by || '').slice(0, 60) }; ch = true; }
  }
  if (ch) { localStorage.setItem(MODES_KEY, JSON.stringify(cache)); onModesChanged(); }
  return ch;
};
let lastSelfMode: SyncMode | null = null;
const onModesChanged = () => {
  modeListeners.forEach(f => f());
  // صلاحية هذا الجهاز تغيّرت ⇒ تبادل متجهات الحالة من جديد (يُرسل/يُستقبل ما فات)
  const mine = modeOf(getDeviceId());
  if (lastSelfMode !== null && mine !== lastSelfMode) { const d = getDoc(); if (d) send(MSG_SV, Y.encodeStateVector(d)); }
  lastSelfMode = mine;
};
/** المدير/المشرف: تحديد ما يرسله ويستقبله جهاز */
export const setDeviceSyncMode = (id: string, m: SyncMode) => {
  const doc = getDoc(); if (!doc || isHubDevice(id)) return;
  const by = (() => { try { const u = JSON.parse(localStorage.getItem('currentUser') || 'null'); return `${u?.name || u?.username || ''} · ${getDeviceName()}`; } catch { return getDeviceName(); } })();
  const rec: ModeRecord = { m, at: Date.now(), by };
  doc.transact(() => doc.getMap<ModeRecord>('syncModes').set(id, rec), LOCAL_ORIGIN);
  mergeModes({ [id]: rec });
  sendModes();
  const name = listDevices().find(d => d.id === id)?.name || id;
  audit({ col: 'sync', note: `صلاحية المزامنة لـ«${name}»: ${m === 'both' ? 'يرسل ويستقبل' : m === 'send' ? 'يرسل فقط' : 'يستقبل فقط'}` });
};
const sendModes = () => {
  const m = getSyncModes();
  if (Object.keys(m).length) send(MSG_MODES, new TextEncoder().encode(JSON.stringify(m)));
};
const sendUpdate = (update: Uint8Array) => {
  const id = new TextEncoder().encode(getDeviceId());
  const body = new Uint8Array(1 + id.length + update.length);
  body[0] = id.length; body.set(id, 1); body.set(update, 1 + id.length);
  send(MSG_UPDATE_FROM, body);
  // توافق: جهاز بنسخة أقدم من 2.9.10 في المجموعة لا يفهم MSG_UPDATE_FROM ⇒ الصيغة القديمة أيضاً
  // (عند الأجهزة الجديدة تطبيقها مرتين لا يغيّر شيئاً في Y.js)
  if ([...peers.values()].some(p => (p.v || 1) < 2)) send(MSG_UPDATE, update);
};

export const getDeviceId = (): string => {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    const b = new Uint8Array(8); crypto.getRandomValues(b);
    id = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
};

export const detectPlatform = (): 'linux' | 'android' | 'web' => {
  if ((window as any).electronAPI) return 'linux';
  if ((window as any).Capacitor?.isNativePlatform?.()) return 'android';
  return 'web';
};

export const getDeviceName = (): string =>
  localStorage.getItem('matjari_device_name') ||
  ({ linux: 'حاسوب لينكس', android: 'هاتف أندرويد', web: 'متصفح' } as const)[detectPlatform()];
export const setDeviceName = (n: string) => localStorage.setItem('matjari_device_name', n.trim().slice(0, 40));

export const loadSyncConfig = (): SyncConfig | null => {
  try { const c = JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); return c && c.key ? c : null; }
  catch { return null; }
};
export const saveSyncConfig = (c: SyncConfig | null) => {
  if (c) localStorage.setItem(CFG_KEY, JSON.stringify(c)); else localStorage.removeItem(CFG_KEY);
};

// ─── رمز المفتاح: base32 (Crockford) ─────────────────────────
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const toB32 = (bytes: Uint8Array): string => {
  let bits = 0, val = 0, out = '';
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
};
const fromB32 = (s: string): Uint8Array | null => {
  const clean = s.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  let bits = 0, val = 0; const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) return null;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
};

export const newKeyCode = (): string => {
  const k = new Uint8Array(16); crypto.getRandomValues(k);
  return toB32(k);
};
/** للعرض: XXXX-XXXX-... */
export const formatKeyCode = (code: string) => code.replace(/(.{4})(?=.)/g, '$1-');
export const isValidKeyCode = (code: string) => fromB32(code)?.length === 16;

// ─── رمز الربط (QR / نص) ─────────────────────────────────────
export interface PairingInfo { key: string; hosts: string[]; groupName?: string; hubPub?: string }
export const encodePairing = (p: PairingInfo): string =>
  [QR_PREFIX, '2', p.key, p.hosts.join(','), encodeURIComponent(p.groupName || ''), p.hubPub || ''].join('|');
export const decodePairing = (text: string): PairingInfo | null => {
  const parts = text.trim().split('|');
  if (parts[0] !== QR_PREFIX || (parts[1] !== '1' && parts[1] !== '2')) return null;
  const key = parts[2] || '';
  if (!isValidKeyCode(key)) return null;
  const hosts = (parts[3] || '').split(',').map(h => h.trim()).filter(Boolean);
  let groupName = ''; try { groupName = decodeURIComponent(parts[4] || ''); } catch {}
  const hubPub = /^[0-9a-f]{64}$/.test(parts[5] || '') ? parts[5] : undefined;
  return { key: key.toUpperCase(), hosts, groupName, hubPub };
};
// ─── رمز الانضمام (v2.9.10): عنوان المركز فقط — بلا مفتاح ─────────
// المفتاح لا يُعرض أبداً: QR والرمز المكتوب يقودان إلى طلب انضمام يوافق عليه المدير على
// المركز، ثم يصل المفتاح مشفّراً للجهاز المقبول وحده (ECDH).
const JOIN_PREFIX = 'MATJARI-JOIN';
export interface JoinInfo { hosts: string[]; groupName?: string; hubPub?: string }
export const encodeJoin = (j: JoinInfo): string =>
  [JOIN_PREFIX, '1', j.hosts.join(','), encodeURIComponent(j.groupName || ''), j.hubPub || ''].join('|');
/** يقبل رمز الانضمام الجديد، أو رمز ربط قديم (2.9.9 — يُستعمل عنوانه فقط)، أو عنواناً مكتوباً */
export const decodeJoin = (text: string): JoinInfo | null => {
  const t = (text || '').trim();
  const parts = t.split('|');
  if (parts[0] === JOIN_PREFIX) {
    const hosts = (parts[2] || '').split(',').map(h => normalizeHost(h)).filter(Boolean);
    let groupName = ''; try { groupName = decodeURIComponent(parts[3] || ''); } catch {}
    const hubPub = /^[0-9a-f]{64}$/.test(parts[4] || '') ? parts[4] : undefined;
    return hosts.length ? { hosts, groupName, hubPub } : null;
  }
  const old = decodePairing(t);
  if (old) return { hosts: old.hosts.map(h => normalizeHost(h)).filter(Boolean), groupName: old.groupName, hubPub: old.hubPub };
  const hosts = t.split(/[\s,·]+/).filter(x => /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$|^bt:/i.test(x)).map(h => normalizeHost(h)).filter(Boolean);
  return hosts.length ? { hosts } : null;
};
/** بصمة قصيرة للمركز (للتحقق بالعين عند الانضمام كتابةً) */
export const hubFingerprint = (pub?: string) => (pub || getIdentity().pub).slice(0, 8).toUpperCase().replace(/(.{4})/, '$1-');

/** "192.168.1.5" أو "192.168.1.5:47800" ⇒ host:port */
export const normalizeHost = (h: string, port = DEFAULT_SYNC_PORT): string => {
  // بلوتوث: bt:AA:BB:CC:DD:EE:FF (عنوان الجهاز، بلا منفذ)
  const bt = h.trim().match(/^bt:((?:[0-9a-f]{2}:){5}[0-9a-f]{2})$/i);
  if (bt) return `bt:${bt[1].toUpperCase()}`;
  const s = h.trim().replace(/^(wss?|https?):\/\//, '').replace(/\/.*$/, '');
  if (!s) return '';
  return /:\d+$/.test(s) ? s : `${s}:${port}`;
};

// ─── التشفير ─────────────────────────────────────────────────
const roomOf = (key: Uint8Array): string => {
  const h = sha256(new Uint8Array([...new TextEncoder().encode('matjari-room-v1:'), ...key]));
  return Array.from(h.slice(0, 16), x => x.toString(16).padStart(2, '0')).join('');
};
const seal = (key: Uint8Array, plain: Uint8Array): Uint8Array => {
  const iv = new Uint8Array(12); crypto.getRandomValues(iv);
  const ct = gcm(key, iv).encrypt(plain);
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return out;
};
const open = (key: Uint8Array, data: Uint8Array): Uint8Array | null => {
  if (data.length < 28) return null;
  try { return gcm(key, data.subarray(0, 12)).decrypt(data.subarray(12)); } catch { return null; }
};
const frame = (type: number, body: Uint8Array) => {
  const f = new Uint8Array(body.length + 1); f[0] = type; f.set(body, 1); return f;
};

// ─── الحالة المعروضة ─────────────────────────────────────────
export interface PeerInfo { id: string; name: string; platform: string; role: string; seen: number; /** 2 = 2.9.10+ (تحديثات بمعرّف المرسِل) */ v?: number }
export interface SyncStatus {
  state: 'off' | 'starting' | 'connecting' | 'online' | 'offline' | 'error';
  host?: string;
  peers: PeerInfo[];
  lastSyncAt?: number;
  error?: string;
  /** للمركز: عناوين الشبكة والمنفذ، وهل يستقبل عبر البلوتوث (أندرويد) */
  hub?: { port: number; addresses: string[]; bt?: boolean };
}
let status: SyncStatus = { state: 'off', peers: [] };
const listeners = new Set<(s: SyncStatus) => void>();
const emit = (patch: Partial<SyncStatus>) => {
  status = { ...status, ...patch };
  listeners.forEach(fn => fn(status));
};
export const getSyncStatus = () => status;
export const onSyncStatus = (fn: (s: SyncStatus) => void) => { listeners.add(fn); fn(status); return () => { listeners.delete(fn); }; };

// ─── المحرّك ─────────────────────────────────────────────────
let ws: SockLike | null = null;
let keyBytes: Uint8Array | null = null;
let room = '';
let cfg: SyncConfig | null = null;
let running = false;
/** جيل التشغيل: كل startSync/stopSync يزيده ⇒ أي حلقة اتصال قديمة تتوقف (حتى مع تشغيل مزدوج) */
let gen = 0;
let retryTimer: any = null;
let presenceTimer: any = null;
let backoff = 1000;
const peers = new Map<string, PeerInfo>();
let docUnsub: (() => void) | null = null;

const send = (type: number, body: Uint8Array) => {
  if (!ws || ws.readyState !== 1 || !keyBytes) return;
  ws.send(seal(keyBytes, frame(type, body)));
};
const sendPresence = () => send(MSG_PRESENCE, new TextEncoder().encode(JSON.stringify({
  id: getDeviceId(), name: getDeviceName(), platform: detectPlatform(), role: cfg?.role || 'member', pub: getIdentity().pub, v: 2,
})));
const publishPeers = () => {
  const now = Date.now();
  for (const [id, p] of peers) if (now - p.seen > 50000) peers.delete(id);
  emit({ peers: [...peers.values()] });
};

const handle = (raw: Uint8Array) => {
  const doc = getDoc();
  if (!doc || !keyBytes) return;
  const msg = open(keyBytes, raw);
  if (!msg || msg.length < 1) return; // مفتاح مختلف أو رسالة تالفة ⇒ تجاهل
  const type = msg[0];
  const body = msg.subarray(1);
  switch (type) {
    case MSG_SV:
    case MSG_SV_REPLY: {
      // جهاز «يستقبل فقط» لا يرسل ما عنده
      if (canSendDev(getDeviceId())) {
        const diff = Y.encodeStateAsUpdate(doc, body);
        // تحديث فارغ ≈ 2 بايت — لا داعي لإرساله
        if (diff.length > 2) sendUpdate(diff);
      }
      if (type === MSG_SV) send(MSG_SV_REPLY, Y.encodeStateVector(doc));
      break;
    }
    case MSG_UPDATE: // من نسخة أقدم من 2.9.10 (بلا معرّف مرسِل)
      if (!canRecvDev(getDeviceId())) { noteBlocked('?'); break; }
      Y.applyUpdate(doc, body, new SyncFrom(''));
      emit({ lastSyncAt: Date.now() });
      break;
    case MSG_UPDATE_FROM: {
      const n = body[0];
      if (body.length < 1 + n) break;
      const from = new TextDecoder().decode(body.subarray(1, 1 + n));
      if (!canRecvDev(getDeviceId()) || !canSendDev(from) || !isApproved(from) || doc.getMap('revoked').has(from)) { noteBlocked(from); break; }
      Y.applyUpdate(doc, body.subarray(1 + n), new SyncFrom(from));
      emit({ lastSyncAt: Date.now() });
      break;
    }
    case MSG_MODES:
      try { mergeModes(JSON.parse(new TextDecoder().decode(body))); } catch {}
      break;
    case MSG_REKEY:
      onRekey(body);
      break;
    case MSG_PRESENCE: {
      try {
        const p = JSON.parse(new TextDecoder().decode(body));
        if (p && p.id && p.id !== getDeviceId()) {
          if (cfg?.role === 'hub' && !isApproved(String(p.id)) && !strangers.has(String(p.id))) {
            strangers.set(String(p.id), { id: String(p.id), name: String(p.name || '').slice(0, 40), platform: String(p.platform || ''), at: Date.now() });
            emitStrangers();
            audit({ col: 'sync', note: `جهاز غير معتمد حاول الاتصال: ${String(p.name || p.id).slice(0, 40)} — بياناته مرفوضة` });
          }
          const isNew = !peers.has(p.id);
          peers.set(p.id, { id: String(p.id), name: String(p.name || '').slice(0, 40), platform: String(p.platform || ''), role: String(p.role || ''), seen: Date.now(), v: Number(p.v) || 1 });
          if (isNew) sendPresence(); // ليعرفنا الجهاز الجديد فوراً
          // جهاز بنسخة قديمة ظهر ⇒ تبادل الحالة من جديد ليصله ما أرسلناه قبل أن نعرف أنه قديم
          if (isNew && !(Number(p.v) >= 2)) { const d = getDoc(); if (d) send(MSG_SV, Y.encodeStateVector(d)); }
          publishPeers();
        }
      } catch {}
      break;
    }
  }
};

const candidates = (): string[] => {
  if (!cfg) return [];
  if (cfg.role === 'hub') return [`127.0.0.1:${status.hub?.port || cfg.port}`];
  const list = [...cfg.hosts];
  // متصفح فُتح من المركز نفسه (http://IP:47800/) ⇒ نفس العنوان أولاً
  if (detectPlatform() === 'web' && location.protocol === 'http:' && location.host && !list.includes(location.host)) {
    if (cfg.hosts.some(h => h.split(':')[1] === location.port)) list.unshift(location.host);
  }
  return list;
};

const tryConnect = (host: string): Promise<SockLike | null> => new Promise(resolve => {
  let done = false;
  let sock: SockLike;
  try { sock = openSocket(host); } catch { resolve(null); return; }
  sock.binaryType = 'arraybuffer';
  // البلوتوث أبطأ في الاتصال
  const t = setTimeout(() => { if (!done) { done = true; try { sock.close(); } catch {} resolve(null); } }, host.startsWith('bt:') ? 16000 : 4500);
  sock.onopen = () => { if (done) return; done = true; clearTimeout(t); resolve(sock); };
  sock.onerror = () => { if (done) return; done = true; clearTimeout(t); resolve(null); };
});

const connectLoop = async () => {
  if (!running) return;
  const myGen = gen;
  emit({ state: 'connecting', error: undefined });
  for (const host of candidates()) {
    const sock = await tryConnect(host);
    if (!running || myGen !== gen) { sock?.close(); return; }
    if (!sock) continue;
    ws = sock;
    backoff = 1000;
    sock.onmessage = ev => {
      if (typeof ev.data === 'string') {
        try {
          const m = JSON.parse(ev.data);
          if (m.t === 'peers' && m.n === 0) { peers.clear(); publishPeers(); }
          else if (m.t === 'peers') sendPresence();
          else if (m.t === 'pair-req' || m.t === 'pair-cancel' || m.t === 'pair-done') onPairMessage(m);
        } catch {}
        return;
      }
      handle(new Uint8Array(ev.data as ArrayBuffer));
    };
    sock.onerror = null;
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null; peers.clear();
      emit({ state: running ? 'offline' : 'off', peers: [] });
      scheduleRetry();
    };
    sock.send(JSON.stringify({ t: 'join', room }));
    if (cfg?.role === 'hub') sock.send(JSON.stringify({ t: 'pair-listen' }));
    else if (cfg && cfg.hosts[0] !== host) {
      // العنوان الذي نجح أولاً في المرة القادمة
      cfg = { ...cfg, hosts: [host, ...cfg.hosts.filter(h => h !== host)].slice(0, 6) };
      saveSyncConfig(cfg);
    }
    fails = 0;
    emit({ state: 'online', host });
    registerSelf();
    sendPresence();
    sendModes();
    const doc = getDoc();
    if (doc) send(MSG_SV, Y.encodeStateVector(doc));
    return;
  }
  if (myGen !== gen) return;
  emit({ state: 'offline', error: 'تعذّر الوصول إلى الجهاز المركز' });
  fails++;
  // عضو فشل مرتين ⇒ ربما تغيّر عنوان المركز (DHCP): نبحث عنه ببصمة الغرفة
  if (cfg?.role === 'member' && fails >= 2 && Date.now() - lastHeal > 120000) {
    lastHeal = Date.now();
    const found = await findHubForRoom(room, cfg.hosts);
    if (running && myGen === gen && found && cfg && !cfg.hosts.includes(found)) {
      cfg = { ...cfg, hosts: [found, ...cfg.hosts].slice(0, 6) };
      saveSyncConfig(cfg);
      audit({ col: 'sync', note: `عُثر على المركز في عنوان جديد: ${found}` });
      backoff = 1000;
    }
  }
  scheduleRetry();
};
let fails = 0;
let lastHeal = 0;

const scheduleRetry = () => {
  if (!running || retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = null; connectLoop(); }, backoff);
  backoff = Math.min(backoff * 2, 30000);
};

/** بدء المزامنة حسب الإعداد المحفوظ (يُستدعى عند الإقلاع وبعد الربط) */
export const startSync = async (): Promise<void> => {
  stopSync();
  const myGen = gen;
  cfg = loadSyncConfig();
  const doc = getDoc();
  if (!cfg) return;
  if (!doc) { emit({ state: 'error', error: 'التخزين الجديد غير مفعّل على هذا الجهاز' }); return; }
  if (cfg.revoked || doc.getMap('revoked').has(getDeviceId())) { markRevoked(); return; }
  const k = fromB32(cfg.key);
  if (!k || k.length !== 16) { emit({ state: 'error', error: 'رمز المفتاح غير صالح' }); return; }
  keyBytes = k;
  room = roomOf(k);
  running = true;

  if (cfg.role === 'hub') {
    const api = hubApi();
    if (!api) { emit({ state: 'error', error: 'تشغيل المركز متاح في تطبيق لينكس أو أندرويد فقط' }); running = false; return; }
    emit({ state: 'starting' });
    const r = await api.start({ port: cfg.port, name: cfg.groupName || '' });
    if (!running || myGen !== gen) return;
    if (!r?.ok) { emit({ state: 'error', error: r?.error || 'تعذّر تشغيل خادم المزامنة' }); running = false; return; }
    emit({ hub: { port: r.port, addresses: r.addresses || [], bt: !!r.bt } });
    migrateApproved();
  }

  const onUpdate = (update: Uint8Array, origin: any) => {
    if (origin === SYNC_ORIGIN || origin instanceof SyncFrom) return;
    if (!canSendDev(getDeviceId())) return; // «يستقبل فقط»: التعديلات تبقى على هذا الجهاز
    sendUpdate(update);
  };
  doc.on('update', onUpdate);
  startJournal();
  lastSelfMode = modeOf(getDeviceId());
  const sm = doc.getMap('syncModes');
  const onSm = () => onModesChanged();
  sm.observe(onSm);
  const rv = doc.getMap('revoked');
  const onRevoked = () => { if (rv.has(getDeviceId())) markRevoked(); };
  rv.observe(onRevoked);
  docUnsub = () => { doc.off('update', onUpdate); rv.unobserve(onRevoked); sm.unobserve(onSm); };
  presenceTimer = setInterval(() => { sendPresence(); sendModes(); publishPeers(); registerSelf(); }, 20000);
  connectLoop();
  if (cfg.role === 'hub') startLegacyListeners();
};

// ─── سحب الصلاحية وتغيير المفتاح ─────────────────────────────
const markRevoked = () => {
  const c = loadSyncConfig();
  if (c && !c.revoked) saveSyncConfig({ ...c, revoked: true });
  stopSync();
  emit({ state: 'error', error: 'سُحبت صلاحية هذا الجهاز من المجموعة' });
};

/** مغلّفات المفتاح الجديد لكل جهاز غير مسحوب (عدا المركز نفسه) */
const envelopesFor = (newKey: Uint8Array, onlyId?: string): Record<string, string> => {
  const me = getIdentity(); const env: Record<string, string> = {};
  for (const d of listDevices()) {
    if (d.revoked || d.id === getDeviceId() || !/^[0-9a-f]{64}$/.test(d.pub || '')) continue;
    if (onlyId && d.id !== onlyId) continue;
    try { env[d.id] = b64(seal(pairKey(me.priv, d.pub), newKey)); } catch {}
  }
  return env;
};
const rekeyBody = (epoch: number, env: Record<string, string>) =>
  new TextEncoder().encode(JSON.stringify({ epoch, from: getDeviceId(), env }));

/** عضو: وصلت رسالة تغيير مفتاح */
const onRekey = (body: Uint8Array) => {
  if (!cfg || cfg.role !== 'member') return;
  let m: any; try { m = JSON.parse(new TextDecoder().decode(body)); } catch { return; }
  const mine = m?.env?.[getDeviceId()];
  if (!mine || (m.epoch || 0) <= (cfg.epoch || 0)) return;
  const hubPub = cfg.hubPub || listDevices().find(d => d.role === 'hub' && d.id === m.from)?.pub;
  if (!hubPub) return;
  const newKey = open(pairKey(getIdentity().priv, hubPub), unb64(mine)); // يفشل إن لم يكن من المركز
  if (!newKey || newKey.length !== 16) return;
  saveSyncConfig({ ...cfg, key: toB32(newKey), epoch: m.epoch, hubPub });
  setTimeout(() => startSync(), 50);
};

/** المركز: سحب صلاحية جهاز ثم تغيير مفتاح المجموعة */
export const revokeDevice = async (id: string): Promise<boolean> => {
  const doc = getDoc(); const c = loadSyncConfig();
  if (!doc || !c || c.role !== 'hub' || id === getDeviceId()) return false;
  const dev = listDevices().find(d => d.id === id);
  doc.transact(() => doc.getMap<RevokedRecord>('revoked').set(id, { at: Date.now(), by: getDeviceName(), name: dev?.name || id }), LOCAL_ORIGIN);
  audit({ col: 'sync', note: `سحب صلاحية جهاز: ${dev?.name || id}` });
  await new Promise(r => setTimeout(r, 300)); // ليصل خبر السحب للأجهزة المتصلة
  const newKey = new Uint8Array(16); crypto.getRandomValues(newKey);
  const epoch = (c.epoch || 0) + 1;
  send(MSG_REKEY, rekeyBody(epoch, envelopesFor(newKey)));
  await new Promise(r => setTimeout(r, 300));
  saveSyncConfig({ ...c, key: toB32(newKey), epoch, oldKeys: [c.key, ...(c.oldKeys || [])].slice(0, 5) });
  await startSync();
  return true;
};

/** المركز: الاستماع في الغرف القديمة — جهاز غير مسحوب يظهر هناك ⇒ يُسلَّم المفتاح الجديد */
let legacySocks: SockLike[] = [];
const startLegacyListeners = () => {
  const c = cfg; if (!c || c.role !== 'hub' || !c.oldKeys?.length) return;
  const host = `127.0.0.1:${status.hub?.port || c.port}`;
  for (const oldCode of c.oldKeys) {
    const oldKey = fromB32(oldCode); if (!oldKey || oldKey.length !== 16) continue;
    let sock: SockLike;
    try { sock = openSocket(host); } catch { continue; }
    sock.binaryType = 'arraybuffer';
    sock.onopen = () => sock.send(JSON.stringify({ t: 'join', room: roomOf(oldKey) }));
    sock.onmessage = ev => {
      if (typeof ev.data === 'string' || !keyBytes) return;
      const msg = open(oldKey, new Uint8Array(ev.data as ArrayBuffer));
      if (!msg || msg[0] !== MSG_PRESENCE) return; // لا مزامنة بيانات في الغرف القديمة
      try {
        const p = JSON.parse(new TextDecoder().decode(msg.subarray(1)));
        const env = envelopesFor(keyBytes, String(p.id));
        if (env[p.id]) sock.send(seal(oldKey, frame(MSG_REKEY, rekeyBody(cfg?.epoch || 0, env))));
      } catch {}
    };
    legacySocks.push(sock);
  }
};

export const stopSync = () => {
  running = false;
  gen++;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
  docUnsub?.(); docUnsub = null;
  legacySocks.forEach(x => { try { x.close(); } catch {} }); legacySocks = [];
  const s = ws; ws = null;
  try { s?.close(); } catch {}
  peers.clear();
  pairReqs.clear(); emitPairs();
  emit({ state: 'off', peers: [], host: undefined, error: undefined, hub: undefined });
};

// ─── طلبات الانضمام (المركز) ────────────────────────────────
export interface PairRequest { cid: number; id: string; name: string; platform: string; pub: string; addr: string; code: string; at: number }
const pairReqs = new Map<number, PairRequest>();
const pairListeners = new Set<(r: PairRequest[]) => void>();
const emitPairs = () => { const l = [...pairReqs.values()]; pairListeners.forEach(fn => fn(l)); };
export const onPairRequests = (fn: (r: PairRequest[]) => void) => { pairListeners.add(fn); fn([...pairReqs.values()]); return () => { pairListeners.delete(fn); }; };
/** رمز تحقق من 6 أرقام مشتق من مفتاح الجهاز الطالب — يظهر على الجهازين للمطابقة */
export const pairCode = (pubHex: string): string => {
  const h = sha256(new Uint8Array([...new TextEncoder().encode('matjari-pair-v1:'), ...fromHex(pubHex)]));
  return String(((h[0] << 16) | (h[1] << 8) | h[2]) % 1000000).padStart(6, '0');
};
const onPairMessage = (m: any) => {
  if (!cfg || cfg.role !== 'hub') return;
  if (m.t === 'pair-req' && /^[0-9a-f]{64}$/.test(m.pub || '')) {
    pairReqs.set(m.cid, { cid: m.cid, id: String(m.id || ''), name: String(m.name || ''), platform: String(m.platform || ''), pub: m.pub, addr: String(m.addr || '').replace(/^::ffff:/, ''), code: pairCode(m.pub), at: Date.now() });
  } else pairReqs.delete(m.cid);
  emitPairs();
};
/** المركز: قبول أو رفض طلب انضمام. القبول يرسل رمز الربط مشفّراً للجهاز الطالب وحده */
export const respondPairing = (cid: number, accept: boolean): boolean => {
  const r = pairReqs.get(cid); const pairing = accept ? currentPairing() : null;
  if (!r || !ws || ws.readyState !== 1) return false;
  if (accept && !pairing) return false;
  const msg: any = { t: 'pair-res', cid, ok: accept };
  if (accept && pairing) {
    const me = getIdentity();
    msg.hubPub = me.pub;
    msg.data = b64(seal(pairKey(me.priv, r.pub), new TextEncoder().encode(pairing)));
    approveDevice(r.id, r.name || r.addr);
    audit({ col: 'sync', note: `قبول انضمام جهاز: ${r.name || r.addr}` });
  }
  ws.send(JSON.stringify(msg));
  pairReqs.delete(cid); emitPairs();
  return true;
};

// ─── الاكتشاف ────────────────────────────────────────────────
export interface FoundHub { host: string; name: string; rooms: string[]; pairing: boolean; bt?: boolean }
const parseHub = (host: string, j: any): FoundHub | null => {
  if (j?.app !== 'matjari-hub') return null;
  return { host, name: String(j.name || '').slice(0, 60), rooms: Array.isArray(j.rooms) ? j.rooms.map(String) : [], pairing: !!j.pairing, bt: !!j.bt };
};
const probe = async (host: string, ms = 1200): Promise<FoundHub | null> => {
  const n = getNative();
  if (n) { // أندرويد: من Java (الصفحة https لا تصل إلى http://IP)
    try { const r = await n.probe({ host, ms }); return r.json ? parseHub(host, JSON.parse(r.json)) : null; } catch { return null; }
  }
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(`http://${host}/matjari-hub`, { signal: ctl.signal, cache: 'no-store' });
    return parseHub(host, await r.json());
  } catch { return null; } finally { clearTimeout(t); }
};
const COMMON_NETS = ['192.168.1', '192.168.0', '192.168.43', '192.168.100', '10.0.0', '192.168.8', '192.168.2', '172.20.10', '192.168.88', '10.0.1', '192.168.10'];
const netOf = (h: string) => { const m = h.match(/^(\d+\.\d+\.\d+)\.\d+/); return m ? m[1] : ''; };
/** هل يمكن للصفحة الوصول إلى http://IP (صفحة https على الويب تمنع ذلك)؟ */
export const canDiscover = () => detectPlatform() !== 'web' || location.protocol === 'http:';

/**
 * البحث عن المراكز في الشبكة.
 * لينكس: نداءات UDP أولاً (فوري). ثم مسح عناوين الشبكات المحلية المحتملة عبر HTTP.
 * stopWhen: أوقف المسح عند أول نتيجة تحقق الشرط.
 */
export const discoverHubs = async (opts: {
  onFound?: (h: FoundHub) => void; onProgress?: (done: number, total: number) => void;
  signal?: { aborted: boolean }; hints?: string[]; stopWhen?: (h: FoundHub) => boolean; nets?: string[];
} = {}): Promise<FoundHub[]> => {
  const found = new Map<string, FoundHub>();
  let stop = false;
  const add = (h: FoundHub) => {
    if (found.has(h.host)) return;
    found.set(h.host, h); opts.onFound?.(h);
    if (opts.stopWhen?.(h)) stop = true;
  };
  const nets: string[] = [];
  const pushNet = (n: string) => { if (n && !nets.includes(n) && !n.startsWith('127.')) nets.push(n); };
  // 1) المتصفح فُتح من المركز نفسه
  if (detectPlatform() === 'web' && location.protocol === 'http:' && location.host) {
    const h = await probe(location.host); if (h) add(h);
    pushNet(netOf(location.hostname));
  }
  // 2) العناوين المعروفة سابقاً
  for (const x of opts.hints || []) { if (stop) break; if (x.startsWith('bt:')) continue; const h = await probe(normalizeHost(x)); if (h) add(h); pushNet(netOf(x)); }
  // 3) نداءات UDP (لينكس / أندرويد)
  const api = (window as any).electronAPI;
  const native = getNative();
  if (!stop && (api?.syncDiscover || native)) {
    try {
      const r = api?.syncDiscover ? await api.syncDiscover(3500) : await native!.discover({ ms: 3500 });
      for (const b of r.hubs || []) { const h = await probe(b.host); if (h) add(h); }
      (r.addresses || []).forEach((a: string) => pushNet(netOf(a)));
    } catch {}
  }
  if (stop || opts.signal?.aborted) return [...found.values()];
  // 4) مسح الشبكة (HTTP)
  (opts.nets || COMMON_NETS).forEach(pushNet);
  const port = DEFAULT_SYNC_PORT;
  if (native) { // أندرويد: المسح في Java (أسرع، ولا يمرّ بقيود الصفحة)
    const subs = await Promise.all([
      native.addListener('scanFound', e => { try { const h = parseHub(e.host, JSON.parse(e.json)); if (h) { add(h); if (stop) native.scanStop(); } } catch {} }),
      native.addListener('scanProgress', e => { opts.onProgress?.(e.done, e.total); if (opts.signal?.aborted) native.scanStop(); }),
    ]);
    try { await native.scan({ nets, port, ms: 1200 }); } finally { subs.forEach(s => s.remove()); }
    return [...found.values()];
  }
  const targets: string[] = [];
  for (const n of nets) for (let i = 1; i < 255; i++) targets.push(`${n}.${i}:${port}`);
  let idx = 0, done = 0;
  const worker = async () => {
    while (idx < targets.length && !stop && !opts.signal?.aborted) {
      const host = targets[idx++];
      if (!found.has(host)) { const h = await probe(host); if (h) add(h); }
      done++; if (done % 16 === 0) opts.onProgress?.(done, targets.length);
    }
  };
  await Promise.all(Array.from({ length: 48 }, worker));
  opts.onProgress?.(targets.length, targets.length);
  return [...found.values()];
};

/**
 * أندرويد: المراكز بين أجهزة البلوتوث المقترنة (أندرويد مركز فقط).
 * يطلب إذن البلوتوث وتشغيله عند الحاجة. كل جهاز يُسأل بالترتيب (قد يستغرق ثوانٍ لكل جهاز).
 */
export const discoverBtHubs = async (opts: { onFound?: (h: FoundHub) => void; onProgress?: (done: number, total: number) => void; signal?: { aborted: boolean } } = {}):
  Promise<{ hubs: FoundHub[]; error?: 'unsupported' | 'denied' | 'off' | 'none' }> => {
  const n = getNative();
  if (!n) return { hubs: [], error: 'unsupported' };
  let s = await n.btState();
  if (!s.supported) return { hubs: [], error: 'unsupported' };
  if (!s.permitted || !s.enabled) s = await n.btRequest();
  if (!s.permitted) return { hubs: [], error: 'denied' };
  if (!s.enabled) return { hubs: [], error: 'off' };
  const { devices } = await n.btDevices();
  if (!devices.length) return { hubs: [], error: 'none' };
  const hubs: FoundHub[] = [];
  let done = 0;
  for (const d of devices) {
    if (opts.signal?.aborted) break;
    try {
      const r = await n.btProbe({ address: d.address });
      const h = r.json ? parseHub(`bt:${d.address.toUpperCase()}`, JSON.parse(r.json)) : null;
      if (h) { if (!h.name) h.name = d.name; hubs.push(h); opts.onFound?.(h); }
    } catch {}
    opts.onProgress?.(++done, devices.length);
  }
  return { hubs };
};
export const canUseBluetooth = () => !!getNative();
/** فتح إعدادات البلوتوث (لاقتران الهاتفين أول مرة) */
export const openBtSettings = () => getNative()?.btSettings();

/** عضو: إيجاد المركز الذي يخدم غرفتنا (بعد تغيّر عنوانه) */
const findHubForRoom = async (r: string, hints: string[]): Promise<string | null> => {
  if (!canDiscover()) return null;
  const nets: string[] = [];
  hints.forEach(h => { const n = netOf(h); if (n && !nets.includes(n)) nets.push(n); });
  if (!nets.length) return null; // بلوتوث فقط ⇒ لا مسح للشبكة
  const list = await discoverHubs({ hints: [], nets, stopWhen: h => h.rooms.includes(r) });
  return list.find(h => h.rooms.includes(r))?.host || null;
};

/**
 * جهاز جديد: طلب الانضمام من مركز مكتشَف. ينتظر موافقة المدير على المركز.
 * يُرجع رمز الربط عند القبول.
 */
export const requestPairing = (host: string, onWait?: (code: string) => void, signal?: { aborted: boolean; cancel?: () => void }, expectPub?: string):
  Promise<{ ok: true; pairing: PairingInfo } | { ok: false; reason: string }> => new Promise(resolve => {
  const me = getIdentity();
  let sock: SockLike;
  try { sock = openSocket(host); } catch { resolve({ ok: false, reason: 'unreachable' }); return; }
  let done = false;
  const finish = (r: any) => { if (done) return; done = true; try { sock.close(); } catch {} resolve(r); };
  if (signal) signal.cancel = () => finish({ ok: false, reason: 'cancelled' });
  sock.onopen = () => sock.send(JSON.stringify({ t: 'pair-req', id: getDeviceId(), name: getDeviceName(), platform: detectPlatform(), pub: me.pub }));
  sock.onerror = () => finish({ ok: false, reason: 'unreachable' });
  sock.onclose = () => finish({ ok: false, reason: 'closed' });
  sock.onmessage = ev => {
    if (typeof ev.data !== 'string') return;
    let m: any; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.t === 'pair-wait') onWait?.(pairCode(me.pub));
    else if (m.t === 'pair-res') {
      if (!m.ok) { finish({ ok: false, reason: m.reason || 'rejected' }); return; }
      if (!/^[0-9a-f]{64}$/.test(m.hubPub || '') || (expectPub && m.hubPub !== expectPub)) { finish({ ok: false, reason: 'bad' }); return; }
      const plain = open(pairKey(me.priv, m.hubPub), unb64(m.data || ''));
      const p = plain ? decodePairing(new TextDecoder().decode(plain)) : null;
      // المركز الذي أجاب يجب أن يكون صاحب المفتاح العام في رمز الربط
      if (!p || (p.hubPub && p.hubPub !== m.hubPub)) { finish({ ok: false, reason: 'bad' }); return; }
      if (!p.hosts.includes(host)) p.hosts.unshift(host);
      finish({ ok: true, pairing: p });
    }
  };
});

/** إيقاف المزامنة ونسيان المجموعة على هذا الجهاز (البيانات تبقى) */
export const leaveGroup = async () => {
  const wasHub = cfg?.role === 'hub';
  stopSync();
  saveSyncConfig(null);
  if (wasHub) { try { await hubApi()?.stop(); } catch {} }
};

/** إنشاء مجموعة جديدة: هذا الجهاز هو المركز */
export const createHub = async (groupName: string, port = DEFAULT_SYNC_PORT) => {
  saveSyncConfig({ role: 'hub', key: newKeyCode(), hosts: [], port, groupName, pairedAt: Date.now(), epoch: 0 });
  audit({ col: 'sync', note: `إنشاء مجموعة مزامنة: ${groupName}` });
  await startSync();
};

/** إعداد عضو (بعد قراءة رمز الربط) — الانضمام الفعلي يكمله JoinScreen */
export const configureMember = (p: PairingInfo) => {
  saveSyncConfig({ role: 'member', key: p.key, hosts: p.hosts.map(h => normalizeHost(h)).filter(Boolean), port: DEFAULT_SYNC_PORT, groupName: p.groupName, pairedAt: Date.now(), hubPub: p.hubPub });
};

/** رمز الانضمام الحالي للمركز (يُعرض QR وكتابةً — بلا مفتاح) */
export const currentJoinCode = (): string | null => {
  const c = loadSyncConfig();
  if (!c || c.role !== 'hub' || !status.hub) return null;
  return encodeJoin({ hosts: status.hub.addresses.map(a => `${a}:${status.hub!.port}`), groupName: c.groupName, hubPub: getIdentity().pub });
};

/** الاسم يتبع اسم المتجر في الإعدادات: على المركز يُحدَّث اسم المجموعة وإعلانه (دون إعادة تشغيل) */
export const followStoreName = (name: string) => {
  const c = loadSyncConfig();
  if (!c || c.role !== 'hub' || !name || c.groupName === name) return;
  saveSyncConfig({ ...c, groupName: name });
  if (cfg) cfg = { ...cfg, groupName: name };
  const api = hubApi();
  if (api && running && status.hub) api.start({ port: status.hub.port, name }).catch(() => {});
};

/** رمز الربط الحالي للمركز (فيه المفتاح — يُرسل مشفّراً للجهاز المقبول فقط، لا يُعرض) */
export const currentPairing = (): string | null => {
  const c = loadSyncConfig();
  if (!c || c.role !== 'hub' || !status.hub) return null;
  return encodePairing({ key: c.key, hosts: status.hub.addresses.map(a => `${a}:${status.hub!.port}`), groupName: c.groupName, hubPub: getIdentity().pub });
};

/** واجهة تشغيل المركز: تطبيق لينكس (Electron) أو أندرويد (MatjariHub) */
const hubApi = (): { start: (o: { port: number; name: string }) => Promise<any>; stop: () => Promise<any> } | null => {
  const api = (window as any).electronAPI;
  if (api?.syncHubStart) return { start: o => api.syncHubStart(o), stop: () => api.syncHubStop?.() };
  const n = getNative();
  if (n) return {
    start: async o => { try { await n.notifRequest(); } catch {} return n.hubStart(o); },
    stop: () => n.hubStop(),
  };
  return null;
};
export const isHubCapable = () => !!hubApi();
/** المركز (أندرويد): تشغيل استقبال البلوتوث بعد منح الإذن أو فتح البلوتوث */
export const enableHubBluetooth = async (): Promise<boolean> => {
  const n = getNative(); if (!n) return false;
  const s = await n.btRequest();
  if (s.hubListening) emit({ hub: status.hub ? { ...status.hub, bt: true } : status.hub });
  return s.hubListening;
};

/** طلب الانضمام عبر رمز انضمام/QR: يجرّب عناوين المركز بالترتيب حتى يصل لأحدها */
export const requestPairingJoin = async (j: JoinInfo, onWait?: (code: string) => void, signal?: { aborted: boolean; cancel?: () => void }) => {
  let last: { ok: false; reason: string } = { ok: false, reason: 'unreachable' };
  for (const h of j.hosts) {
    if (signal?.aborted) return { ok: false as const, reason: 'cancelled' };
    const r = await requestPairing(h, onWait, signal, j.hubPub);
    if (r.ok === true) return r;
    const f = r as { ok: false; reason: string };
    if (f.reason !== 'unreachable' && f.reason !== 'closed') return f;
    last = f;
  }
  return last;
};
