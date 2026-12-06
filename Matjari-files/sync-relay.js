/**
 * sync-relay.js — خادم المزامنة على الشبكة المحلية (v2.9.8)
 *
 * • يعمل داخل تطبيق لينكس (Electron main) أو مستقلاً:  node sync-relay.js [port]
 * • «مرحّل أعمى»: يجمع الأجهزة في غرف ويمرّر رسائلها كما هي.
 *   كل الرسائل مشفّرة طرفياً (AES-GCM) بمفتاح لا يعرفه الخادم ⇒ لا يرى أي بيانات.
 *   اسم الغرفة = بصمة (SHA-256) للمفتاح، لا المفتاح نفسه.
 * • يقدّم أيضاً ملفات التطبيق (dist/) عبر HTTP ⇒ أي متصفح في نفس الشبكة
 *   يفتح http://IP:PORT/ ويتزامن مع الأجهزة الأخرى دون تثبيت.
 *
 * البروتوكول:
 *   العميل ← { t:'join', room }             (نص JSON — أول رسالة)
 *   الخادم ← { t:'peers', n }               (عدد الأجهزة الأخرى في الغرفة، عند كل تغيّر)
 *   ثم رسائل ثنائية تُمرَّر لكل الأجهزة الأخرى في الغرفة دون فهمها.
 *
 * الاكتشاف التلقائي (2.9.8):
 *   • GET /matjari-hub  ⇒ { app:'matjari-hub', v, name, port, rooms }  (CORS مفتوح — للمسح من المتصفح/أندرويد)
 *   • نداء UDP كل 3 ثوانٍ على المنفذ 47801 بنفس المعلومات (لتطبيقات لينكس)
 *   rooms = بصمات الغرف النشطة فقط (لا مفاتيح) ⇒ العضو يجد مركزه إن تغيّر عنوانه.
 *
 * طلب الانضمام دون كتابة المفتاح:
 *   جهاز جديد ← { t:'pair-req', id, name, platform, pub }
 *   الخادم يمرّره (مع cid) لتطبيق المركز فقط — المتصل من 127.0.0.1 بعد { t:'pair-listen' }
 *   المركز يوافق (بكلمة مرور المدير) ⇒ { t:'pair-res', cid, ok, hubPub, data }
 *   data = رمز الربط مشفّراً بمفتاح مشترك (X25519) بين المركز والجهاز الجديد ⇒ الخادم لا يقرؤه.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const dgram = require('dgram');
const { WebSocketServer } = require('ws');

const DEFAULT_PORT = 47800;
const BEACON_PORT = 47801;
const MAX_PENDING_PAIRS = 8;
const MAX_MSG = 64 * 1024 * 1024; // تحديث أولي كبير (صور المنتجات) ممكن

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
};

/** عناوين IPv4 المحلية (لعرضها في رمز الربط) */
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  // عناوين الشبكات المنزلية الشائعة أولاً
  const rank = ip => ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3;
  return out.sort((x, y) => rank(x) - rank(y));
}

/** عناوين البث لكل شبكة محلية (192.168.1.255 …) */
function broadcastAddresses() {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || !a.netmask) continue;
      const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
      out.add(ip.map((x, i) => (x & m[i]) | (~m[i] & 255)).join('.'));
    }
  }
  return [...out];
}

function serveStatic(root, req, res) {
  if (!root) { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end('Matjari sync relay'); return; }
  let p = decodeURIComponent((req.url || '/').split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(root, p));
  if (!file.startsWith(path.normalize(root))) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) {
      // تطبيق صفحة واحدة: أي مسار غير موجود ⇒ index.html
      fs.readFile(path.join(root, 'index.html'), (e2, d2) => {
        if (e2) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'content-type': MIME['.html'] }); res.end(d2);
      });
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
}

/**
 * تشغيل الخادم.
 * @param {{port?:number, host?:string, staticDir?:string, log?:(m:string)=>void}} opts
 * @returns {Promise<{port:number, addresses:string[], close:()=>Promise<void>, stats:()=>object}>}
 */
function startRelay(opts = {}) {
  const port = opts.port || DEFAULT_PORT;
  const host = opts.host || '0.0.0.0';
  const log = opts.log || (() => {});
  const rooms = new Map(); // room → Set<ws>
  const info = { name: opts.name || '' };
  const pairListeners = new Set(); // تطبيق المركز (محلي فقط)
  const pending = new Map();       // cid → ws (جهاز ينتظر الموافقة)
  let nextCid = 1;
  const hubInfo = () => ({ app: 'matjari-hub', v: 1, name: info.name, port: actualPort, rooms: [...rooms.keys()], pairing: pairListeners.size > 0 });
  let actualPort = port;

  const server = http.createServer((req, res) => {
    if ((req.url || '').split('?')[0] === '/matjari-hub') {
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
      res.end(JSON.stringify(hubInfo()));
      return;
    }
    serveStatic(opts.staticDir, req, res);
  });
  const wss = new WebSocketServer({ server, maxPayload: MAX_MSG, perMessageDeflate: false });

  const announce = room => {
    const set = rooms.get(room);
    if (!set) return;
    for (const ws of set) {
      if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'peers', n: set.size - 1 }));
    }
  };

  const isLocal = req => /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '');
  const toListeners = obj => { const s = JSON.stringify(obj); for (const l of pairListeners) if (l.readyState === 1) l.send(s); };
  const str = (x, n) => String(x == null ? '' : x).slice(0, n);

  wss.on('connection', (ws, req) => {
    let room = null;
    let cid = 0;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        let msg; try { msg = JSON.parse(String(data)); } catch { return; }
        if (msg && msg.t === 'join' && typeof msg.room === 'string' && /^[a-f0-9]{16,64}$/.test(msg.room) && !room) {
          room = msg.room;
          if (!rooms.has(room)) rooms.set(room, new Set());
          rooms.get(room).add(ws);
          log(`join ${room.slice(0, 8)} from ${req.socket.remoteAddress} (${rooms.get(room).size})`);
          announce(room);
        } else if (msg && msg.t === 'pair-listen' && isLocal(req)) {
          pairListeners.add(ws);
        } else if (msg && msg.t === 'pair-req' && !room && !cid && /^[0-9a-f]{64}$/.test(msg.pub || '')) {
          if (!pairListeners.size || pending.size >= MAX_PENDING_PAIRS) {
            ws.send(JSON.stringify({ t: 'pair-res', ok: false, reason: pairListeners.size ? 'busy' : 'no-hub' }));
            return;
          }
          cid = nextCid++;
          pending.set(cid, ws);
          log(`pair request ${cid} from ${req.socket.remoteAddress}`);
          toListeners({ t: 'pair-req', cid, id: str(msg.id, 32), name: str(msg.name, 40), platform: str(msg.platform, 12), pub: msg.pub, addr: req.socket.remoteAddress });
          ws.send(JSON.stringify({ t: 'pair-wait' }));
        } else if (msg && msg.t === 'pair-res' && pairListeners.has(ws) && pending.has(msg.cid)) {
          const target = pending.get(msg.cid);
          pending.delete(msg.cid);
          if (target.readyState === 1) {
            target.send(JSON.stringify({ t: 'pair-res', ok: !!msg.ok, hubPub: str(msg.hubPub, 64), data: str(msg.data, 4096), reason: msg.ok ? undefined : 'rejected' }));
          }
          toListeners({ t: 'pair-done', cid: msg.cid });
        }
        return;
      }
      if (!room) return;
      for (const peer of rooms.get(room) || []) {
        if (peer !== ws && peer.readyState === 1) peer.send(data, { binary: true });
      }
    });
    ws.on('close', () => {
      pairListeners.delete(ws);
      if (cid && pending.has(cid)) { pending.delete(cid); toListeners({ t: 'pair-cancel', cid }); }
      if (!room) return;
      const set = rooms.get(room);
      if (set) { set.delete(ws); if (set.size === 0) rooms.delete(room); else announce(room); }
    });
    ws.on('error', () => {});
  });

  // اكتشاف الاتصالات الميتة (هاتف خرج من الشبكة دون إغلاق)
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
    }
  }, 15000);

  // نداء الاكتشاف (UDP) — يفشل بصمت إن منعه جدار ناري
  let beacon = null, beaconTimer = null;
  const startBeacon = () => {
    if (opts.beacon === false) return;
    try {
      beacon = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      beacon.on('error', () => {});
      beacon.bind(0, () => {
        try { beacon.setBroadcast(true); } catch {}
        const ping = () => {
          const msg = Buffer.from(JSON.stringify(hubInfo()));
          for (const b of broadcastAddresses()) beacon.send(msg, opts.beaconPort || BEACON_PORT, b, () => {});
        };
        ping();
        beaconTimer = setInterval(ping, 3000);
      });
    } catch {}
  };

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      actualPort = server.address().port;
      log(`relay listening on ${host}:${actualPort}`);
      startBeacon();
      resolve({
        port: actualPort,
        setInfo: (p) => { if (p && typeof p.name === 'string') info.name = p.name.slice(0, 60); },
        addresses: lanAddresses(),
        stats: () => ({ rooms: rooms.size, clients: wss.clients.size }),
        close: () => new Promise(r => {
          clearInterval(heartbeat);
          if (beaconTimer) clearInterval(beaconTimer);
          try { beacon && beacon.close(); } catch {}
          for (const ws of wss.clients) ws.terminate();
          wss.close(() => server.close(() => r()));
        }),
      });
    });
  });
}

/**
 * الاستماع لنداءات المراكز (UDP) مدةً ثم إرجاع ما وُجد.
 * @returns {Promise<Array<{host:string, port:number, name:string, rooms:string[]}>>}
 */
function discoverHubs(ms = 3500, beaconPort = BEACON_PORT) {
  return new Promise(resolve => {
    const found = new Map();
    let sock;
    const finish = () => { try { sock.close(); } catch {} resolve([...found.values()]); };
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', finish);
      sock.on('message', (buf, rinfo) => {
        try {
          const m = JSON.parse(String(buf));
          if (m && m.app === 'matjari-hub' && Number(m.port)) {
            const key = `${rinfo.address}:${m.port}`;
            found.set(key, { host: key, port: Number(m.port), name: String(m.name || '').slice(0, 60), rooms: Array.isArray(m.rooms) ? m.rooms.slice(0, 20).map(String) : [], pairing: !!m.pairing });
          }
        } catch {}
      });
      sock.bind(beaconPort, () => setTimeout(finish, ms));
    } catch { resolve([]); }
  });
}

module.exports = { startRelay, lanAddresses, discoverHubs, DEFAULT_PORT, BEACON_PORT };

// تشغيل مستقل: node sync-relay.js [port] [staticDir]
if (require.main === module) {
  const port = Number(process.argv[2]) || DEFAULT_PORT;
  const staticDir = process.argv[3] || (fs.existsSync(path.join(__dirname, 'dist', 'index.html')) ? path.join(__dirname, 'dist') : undefined);
  startRelay({ port, staticDir, log: m => console.log('[relay]', m) }).then(r => {
    console.log(`متجري — خادم المزامنة يعمل على المنفذ ${r.port}`);
    r.addresses.forEach(a => console.log(`  http://${a}:${r.port}/`));
  }).catch(e => { console.error('تعذّر التشغيل:', e.message); process.exit(1); });
}
