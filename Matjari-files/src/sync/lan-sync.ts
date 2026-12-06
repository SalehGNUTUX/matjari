/**
 * lan-sync — v2.9.8 (المرحلة 2: المزامنة عبر الشبكة المحلية)
 *
 * • جهاز «مركز» (تطبيق لينكس) يشغّل خادماً مرحّلاً (sync-relay.js) على المنفذ 47800.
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
export interface DeviceRecord { id: string; name: string; platform: string; role: string; pub: string; firstSeen: number; lastSeen: number }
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
  const next: DeviceRecord = { id, name: getDeviceName(), platform: detectPlatform(), role: cfg.role, pub: getIdentity().pub,
    firstSeen: cur?.firstSeen || now, lastSeen: now };
  if (cur && cur.name === next.name && cur.platform === next.platform && cur.role === next.role && cur.pub === next.pub && now - cur.lastSeen < 3600000) return;
  doc.transact(() => m.set(id, next), LOCAL_ORIGIN);
}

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
/** "192.168.1.5" أو "192.168.1.5:47800" ⇒ host:port */
export const normalizeHost = (h: string, port = DEFAULT_SYNC_PORT): string => {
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
export interface PeerInfo { id: string; name: string; platform: string; role: string; seen: number }
export interface SyncStatus {
  state: 'off' | 'starting' | 'connecting' | 'online' | 'offline' | 'error';
  host?: string;
  peers: PeerInfo[];
  lastSyncAt?: number;
  error?: string;
  /** للمركز: عناوين الشبكة والمنفذ */
  hub?: { port: number; addresses: string[] };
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
let ws: WebSocket | null = null;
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
  if (!ws || ws.readyState !== WebSocket.OPEN || !keyBytes) return;
  ws.send(seal(keyBytes, frame(type, body)));
};
const sendPresence = () => send(MSG_PRESENCE, new TextEncoder().encode(JSON.stringify({
  id: getDeviceId(), name: getDeviceName(), platform: detectPlatform(), role: cfg?.role || 'member', pub: getIdentity().pub,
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
      const diff = Y.encodeStateAsUpdate(doc, body);
      // تحديث فارغ ≈ 2 بايت — لا داعي لإرساله
      if (diff.length > 2) send(MSG_UPDATE, diff);
      if (type === MSG_SV) send(MSG_SV_REPLY, Y.encodeStateVector(doc));
      break;
    }
    case MSG_UPDATE:
      Y.applyUpdate(doc, body, SYNC_ORIGIN);
      emit({ lastSyncAt: Date.now() });
      break;
    case MSG_REKEY:
      onRekey(body);
      break;
    case MSG_PRESENCE: {
      try {
        const p = JSON.parse(new TextDecoder().decode(body));
        if (p && p.id && p.id !== getDeviceId()) {
          const isNew = !peers.has(p.id);
          peers.set(p.id, { id: String(p.id), name: String(p.name || '').slice(0, 40), platform: String(p.platform || ''), role: String(p.role || ''), seen: Date.now() });
          if (isNew) sendPresence(); // ليعرفنا الجهاز الجديد فوراً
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

const tryConnect = (host: string): Promise<WebSocket | null> => new Promise(resolve => {
  let done = false;
  let sock: WebSocket;
  try { sock = new WebSocket(`ws://${host}/`); } catch { resolve(null); return; }
  sock.binaryType = 'arraybuffer';
  const t = setTimeout(() => { if (!done) { done = true; try { sock.close(); } catch {} resolve(null); } }, 4000);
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
        } catch {}
        return;
      }
      handle(new Uint8Array(ev.data as ArrayBuffer));
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null; peers.clear();
      emit({ state: running ? 'offline' : 'off', peers: [] });
      scheduleRetry();
    };
    sock.send(JSON.stringify({ t: 'join', room }));
    emit({ state: 'online', host });
    registerSelf();
    sendPresence();
    const doc = getDoc();
    if (doc) send(MSG_SV, Y.encodeStateVector(doc));
    return;
  }
  if (myGen !== gen) return;
  emit({ state: 'offline', error: 'تعذّر الوصول إلى الجهاز المركز' });
  scheduleRetry();
};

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
    const api = (window as any).electronAPI;
    if (!api?.syncHubStart) { emit({ state: 'error', error: 'تشغيل المركز متاح في تطبيق لينكس فقط' }); running = false; return; }
    emit({ state: 'starting' });
    const r = await api.syncHubStart({ port: cfg.port });
    if (!running || myGen !== gen) return;
    if (!r?.ok) { emit({ state: 'error', error: r?.error || 'تعذّر تشغيل خادم المزامنة' }); running = false; return; }
    emit({ hub: { port: r.port, addresses: r.addresses } });
  }

  const onUpdate = (update: Uint8Array, origin: any) => {
    if (origin === SYNC_ORIGIN) return;
    send(MSG_UPDATE, update);
  };
  doc.on('update', onUpdate);
  const rv = doc.getMap('revoked');
  const onRevoked = () => { if (rv.has(getDeviceId())) markRevoked(); };
  rv.observe(onRevoked);
  docUnsub = () => { doc.off('update', onUpdate); rv.unobserve(onRevoked); };
  presenceTimer = setInterval(() => { sendPresence(); publishPeers(); registerSelf(); }, 20000);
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
let legacySocks: WebSocket[] = [];
const startLegacyListeners = () => {
  const c = cfg; if (!c || c.role !== 'hub' || !c.oldKeys?.length) return;
  const host = `127.0.0.1:${status.hub?.port || c.port}`;
  for (const oldCode of c.oldKeys) {
    const oldKey = fromB32(oldCode); if (!oldKey || oldKey.length !== 16) continue;
    let sock: WebSocket;
    try { sock = new WebSocket(`ws://${host}/`); } catch { continue; }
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
  emit({ state: 'off', peers: [], host: undefined, error: undefined, hub: undefined });
};

/** إيقاف المزامنة ونسيان المجموعة على هذا الجهاز (البيانات تبقى) */
export const leaveGroup = async () => {
  const wasHub = cfg?.role === 'hub';
  stopSync();
  saveSyncConfig(null);
  if (wasHub) { try { await (window as any).electronAPI?.syncHubStop?.(); } catch {} }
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

/** رمز الربط الحالي للمركز */
export const currentPairing = (): string | null => {
  const c = loadSyncConfig();
  if (!c || c.role !== 'hub' || !status.hub) return null;
  return encodePairing({ key: c.key, hosts: status.hub.addresses.map(a => `${a}:${status.hub!.port}`), groupName: c.groupName, hubPub: getIdentity().pub });
};

export const isHubCapable = () => !!(window as any).electronAPI?.syncHubStart;
