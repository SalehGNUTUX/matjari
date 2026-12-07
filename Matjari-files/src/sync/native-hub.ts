/**
 * native-hub — v2.9.9: جسر المزامنة الأصلي في أندرويد (MatjariHub، android-native/).
 *
 * • أندرويد كمركز: hubStart/hubStop (خادم المرحّل + النداء + خدمة أمامية + بلوتوث).
 * • اتصالات أصلية: NativeSock يحاكي WebSocket (ما يستعمله lan-sync فقط) لكن الاتصال
 *   يجري في Java — الصفحة https://localhost قد لا تصل إلى ws://IP (محتوى مختلط)،
 *   والبلوتوث (bt:AA:BB:…) غير متاح للصفحة أصلاً.
 * • البحث: نداءات UDP، فحص الشبكة، والأجهزة المقترنة بالبلوتوث.
 * خارج أندرويد (أو APK قديم بلا الإضافة) ⇒ getNative() = null ويعمل كل شيء كما في 2.9.8.
 */
import { Capacitor, registerPlugin, PluginListenerHandle } from '@capacitor/core';

export interface NativeHub {
  hubStart(o: { port: number; name: string }): Promise<{ ok: boolean; port?: number; addresses?: string[]; bt?: boolean; error?: string }>;
  hubStop(): Promise<{ ok: boolean }>;
  hubInfo(): Promise<{ running: boolean; port?: number; addresses: string[]; bt: boolean; clients?: number }>;
  discover(o: { ms: number }): Promise<{ hubs: Array<{ host: string; json: string }>; addresses: string[] }>;
  probe(o: { host: string; ms?: number }): Promise<{ json?: string }>;
  scan(o: { nets: string[]; port: number; ms?: number }): Promise<void>;
  scanStop(): Promise<void>;
  sockOpen(o: { id: string; host: string; ms?: number }): Promise<{ ok: boolean; error?: string }>;
  sockSend(o: { id: string; text?: string; b64?: string }): Promise<void>;
  sockClose(o: { id: string }): Promise<void>;
  btState(): Promise<{ supported: boolean; permitted: boolean; enabled: boolean; hubListening: boolean }>;
  btRequest(): Promise<{ supported: boolean; permitted: boolean; enabled: boolean; hubListening: boolean }>;
  btDevices(): Promise<{ devices: Array<{ address: string; name: string }> }>;
  btProbe(o: { address: string }): Promise<{ json?: string }>;
  btSettings(): Promise<void>;
  notifRequest(): Promise<void>;
  // v2.9.10: التحديث من داخل التطبيق
  appInfo(): Promise<{ version?: string; code?: number }>;
  fetchText(o: { url: string }): Promise<{ status: number; text: string }>;
  updateDownload(o: { url: string; name: string; size: number; sha256?: string }): Promise<{ ok: boolean; file?: string; error?: string; cancelled?: boolean }>;
  updateCancel(): Promise<void>;
  updateInstall(o: { file: string }): Promise<{ ok: boolean; needsPermission?: boolean; error?: string }>;
  openUrl(o: { url: string }): Promise<void>;
  shareApk(o: { title?: string }): Promise<{ ok: boolean; error?: string }>;
  addListener(ev: 'updateProgress', fn: (e: { received: number; total: number }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'sock', fn: (e: { id: string; ev: 'text' | 'bin' | 'close'; data?: string }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'scanFound', fn: (e: { host: string; json: string }) => void): Promise<PluginListenerHandle>;
  addListener(ev: 'scanProgress', fn: (e: { done: number; total: number }) => void): Promise<PluginListenerHandle>;
}

let plugin: NativeHub | null | undefined;
export const getNative = (): NativeHub | null => {
  if (plugin !== undefined) return plugin;
  try {
    plugin = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MatjariHub') ? registerPlugin<NativeHub>('MatjariHub') : null;
  } catch { plugin = null; }
  return plugin;
};

// ─── base64 سريع (رسائل قد تبلغ عدة ميغابايتات) ───
export const toB64 = (b: Uint8Array): string => {
  const parts: string[] = [];
  for (let i = 0; i < b.length; i += 0x8000) parts.push(String.fromCharCode.apply(null, b.subarray(i, i + 0x8000) as any));
  return btoa(parts.join(''));
};
export const fromB64 = (s: string): Uint8Array => {
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

// ─── NativeSock: واجهة WebSocket المصغّرة فوق الجسر ───
export interface SockLike {
  readyState: number;
  binaryType: string;
  send(d: string | Uint8Array | ArrayBuffer): void;
  close(): void;
  onopen: ((ev?: any) => void) | null;
  onmessage: ((ev: { data: string | ArrayBuffer }) => void) | null;
  onclose: ((ev?: any) => void) | null;
  onerror: ((ev?: any) => void) | null;
}

const socks = new Map<string, NativeSock>();
let listening: Promise<any> | null = null;
const ensureListener = (n: NativeHub) => {
  if (!listening) listening = n.addListener('sock', e => {
    const s = socks.get(e.id); if (!s) return;
    if (e.ev === 'text') s.onmessage?.({ data: e.data || '' });
    else if (e.ev === 'bin') { const u = fromB64(e.data || ''); s.onmessage?.({ data: u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer }); }
    else if (e.ev === 'close') s._closed();
  });
  return listening;
};

let seq = 0;
class NativeSock implements SockLike {
  readyState = 0;
  binaryType = 'arraybuffer';
  onopen: SockLike['onopen'] = null;
  onmessage: SockLike['onmessage'] = null;
  onclose: SockLike['onclose'] = null;
  onerror: SockLike['onerror'] = null;
  private id = `s${Date.now().toString(36)}${++seq}`;
  constructor(private n: NativeHub, host: string) {
    socks.set(this.id, this);
    ensureListener(n).then(() => n.sockOpen({ id: this.id, host, ms: 4000 })).then(r => {
      if (this.readyState === 3) { if (r.ok) n.sockClose({ id: this.id }); return; }
      if (r.ok) { this.readyState = 1; this.onopen?.(); }
      else { this.onerror?.({ message: r.error }); this._closed(); }
    }).catch(() => { this.onerror?.(); this._closed(); });
  }
  send(d: string | Uint8Array | ArrayBuffer) {
    if (this.readyState !== 1) return;
    if (typeof d === 'string') this.n.sockSend({ id: this.id, text: d });
    else this.n.sockSend({ id: this.id, b64: toB64(d instanceof Uint8Array ? d : new Uint8Array(d)) });
  }
  close() {
    const was = this.readyState;
    this.readyState = 3;
    if (was === 1) this.n.sockClose({ id: this.id });
    if (was !== 3) { socks.delete(this.id); this.onclose?.(); }
  }
  _closed() {
    if (this.readyState === 3) { socks.delete(this.id); return; }
    this.readyState = 3; socks.delete(this.id); this.onclose?.();
  }
}

/** اتصال بالمركز: host = "IP:PORT" أو "bt:MAC" */
export const openSocket = (host: string): SockLike => {
  const n = getNative();
  if (n) return new NativeSock(n, host);
  if (host.startsWith('bt:')) throw new Error('البلوتوث متاح في تطبيق أندرويد فقط');
  const ws = new WebSocket(`ws://${host}/`);
  ws.binaryType = 'arraybuffer';
  return ws as unknown as SockLike;
};
