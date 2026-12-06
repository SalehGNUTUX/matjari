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
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

const DEFAULT_PORT = 47800;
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

  const server = http.createServer((req, res) => serveStatic(opts.staticDir, req, res));
  const wss = new WebSocketServer({ server, maxPayload: MAX_MSG, perMessageDeflate: false });

  const announce = room => {
    const set = rooms.get(room);
    if (!set) return;
    for (const ws of set) {
      if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'peers', n: set.size - 1 }));
    }
  };

  wss.on('connection', (ws, req) => {
    let room = null;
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
        }
        return;
      }
      if (!room) return;
      for (const peer of rooms.get(room) || []) {
        if (peer !== ws && peer.readyState === 1) peer.send(data, { binary: true });
      }
    });
    ws.on('close', () => {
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

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      log(`relay listening on ${host}:${port}`);
      resolve({
        port,
        addresses: lanAddresses(),
        stats: () => ({ rooms: rooms.size, clients: wss.clients.size }),
        close: () => new Promise(r => {
          clearInterval(heartbeat);
          for (const ws of wss.clients) ws.terminate();
          wss.close(() => server.close(() => r()));
        }),
      });
    });
  });
}

module.exports = { startRelay, lanAddresses, DEFAULT_PORT };

// تشغيل مستقل: node sync-relay.js [port] [staticDir]
if (require.main === module) {
  const port = Number(process.argv[2]) || DEFAULT_PORT;
  const staticDir = process.argv[3] || (fs.existsSync(path.join(__dirname, 'dist', 'index.html')) ? path.join(__dirname, 'dist') : undefined);
  startRelay({ port, staticDir, log: m => console.log('[relay]', m) }).then(r => {
    console.log(`متجري — خادم المزامنة يعمل على المنفذ ${r.port}`);
    r.addresses.forEach(a => console.log(`  http://${a}:${r.port}/`));
  }).catch(e => { console.error('تعذّر التشغيل:', e.message); process.exit(1); });
}
