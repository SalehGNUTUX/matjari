/**
 * updater.js — v2.9.10: التحديث من داخل تطبيق لينكس (فحص ⇐ تنزيل ⇐ تثبيت).
 * مأخوذ من GT-SALAT (electron/updates.ts) مع تبسيط:
 *   • الفحص من GitHub Releases (الأحدث رقماً، مع/بلا التجريبية)
 *   • الحزمة من نفس صيغة التثبيت: AppImage تستبدل نفسها، deb/rpm عبر مدير الحزم (pkexec)
 *   • تنزيل يُستأنَف (Range) والتحقق ببصمة SHA256SUMS.txt المرفقة بالإصدار
 *   • إن تعذّر التثبيت التلقائي تبقى الحزمة منزَّلة ويُعرض الأمر اليدوي
 */
'use strict';
const { app, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const OWNER_REPO = 'SalehGNUTUX/matjari';
const RELEASES_API = `https://api.github.com/repos/${OWNER_REPO}/releases?per_page=20`;
const RELEASES_PAGE = `https://github.com/${OWNER_REPO}/releases/latest`;
const PKG_NAME = 'matjari-pos';
const UA = () => `Matjari/${app.getVersion()} (+https://github.com/${OWNER_REPO})`;

const updatesDir = () => {
  const d = path.join(app.getPath('userData'), 'updates');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

// ── مقارنة النسخ (وسوم matjari-2.9.9-beta) ──
function parseVersion(s) {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(String(s || ''));
  if (!m) return null;
  return { num: [+m[1], +m[2], +(m[3] || 0)], pre: m[4] ? m[4].split('.').filter(Boolean) : [] };
}
const versionText = v => v.num.join('.') + (v.pre.length ? `-${v.pre.join('.')}` : '');
function compareVersion(a, b) {
  for (let i = 0; i < 3; i++) if (a.num[i] !== b.num[i]) return a.num[i] - b.num[i];
  if (!a.pre.length && !b.pre.length) return 0;
  if (!a.pre.length) return 1;
  if (!b.pre.length) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    if (i >= a.pre.length) return -1;
    if (i >= b.pre.length) return 1;
    const x = a.pre[i], y = b.pre[i], xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    const c = xn && yn ? +x - +y : xn ? -1 : yn ? 1 : x < y ? -1 : x > y ? 1 : 0;
    if (c) return c;
  }
  return 0;
}
/** النسخة المثبّتة «2.9.10» تقابل وسماً «2.9.10-beta» ⇒ نفس الإصدار (لا نعدّه أحدث) */
function isNewer(tag, current) {
  const a = parseVersion(tag), b = parseVersion(current);
  if (!a || !b) return false;
  return compareVersion({ num: a.num, pre: [] }, { num: b.num, pre: [] }) > 0
    || (compareVersion({ num: a.num, pre: [] }, { num: b.num, pre: [] }) === 0 && b.pre.length > 0 && compareVersion(a, b) > 0);
}

// ── كيف ثُبّتت هذه النسخة؟ ──
const run = (bin, args, timeout = 15000) => new Promise(r => execFile(bin, args, { timeout }, (e, out) => r(e ? null : String(out))));
function packageTypeMarker() {
  try {
    const t = fs.readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf-8').trim().toLowerCase();
    return t === 'deb' || t === 'rpm' ? t : null;
  } catch { return null; }
}
async function detectChannel() {
  const image = process.env.APPIMAGE;
  if (image && fs.existsSync(image)) return { kind: 'appimage', target: image, ext: '.AppImage' };
  if (!app.isPackaged) return { kind: 'dev', target: process.execPath, ext: null };
  const marker = packageTypeMarker();
  const order = marker === 'rpm' ? ['rpm', 'deb'] : ['deb', 'rpm'];
  for (const k of order) {
    const q = k === 'deb' ? await run('dpkg-query', ['-W', '-f=${Status}', PKG_NAME]) : await run('rpm', ['-q', PKG_NAME]);
    if (q && (k === 'rpm' || (q.includes('installed') && !q.includes('not-installed')))) return { kind: k, target: process.execPath, ext: `.${k}` };
  }
  if (marker) return { kind: marker, target: process.execPath, ext: `.${marker}` };
  return { kind: 'unknown', target: process.execPath, ext: null };
}

const ARCH = { x64: ['x86_64', 'amd64', 'x64'], arm64: ['arm64', 'aarch64'] };
function pickAsset(assets, ext) {
  if (!ext) return null;
  const ofType = assets.filter(a => a.name.toLowerCase().endsWith(ext.toLowerCase()));
  const mine = ARCH[process.arch] || [];
  const others = Object.entries(ARCH).filter(([k]) => k !== process.arch).flatMap(([, v]) => v);
  const c = ofType.find(a => mine.some(t => a.name.toLowerCase().includes(t)))
    || ofType.find(a => !others.some(t => a.name.toLowerCase().includes(t)));
  return c ? { name: c.name, size: c.size, url: c.browser_download_url } : null;
}

async function fetchSums(url) {
  const map = new Map();
  if (!url) return map;
  try {
    const r = await net.fetch(url, { headers: { 'User-Agent': UA() } });
    if (r.ok) for (const line of (await r.text()).split('\n')) {
      const m = /^([0-9a-f]{64})\s+\*?(\S+)/.exec(line.trim());
      if (m) map.set(m[2], m[1]);
    }
  } catch {}
  return map;
}

let cached = null;
async function checkForUpdate(opts = {}) {
  const current = app.getVersion();
  const channel = await detectChannel();
  const base = { current, latest: '', available: false, url: RELEASES_PAGE, notes: '', checked: false, tag: '', channel: channel.kind, asset: null };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12000);
    const res = await net.fetch(RELEASES_API, { signal: ctrl.signal, headers: { Accept: 'application/vnd.github+json', 'User-Agent': UA() } });
    clearTimeout(t);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    const usable = list.filter(r => !r.draft && (opts.allowPrerelease || !r.prerelease) && parseVersion(r.tag_name))
      .sort((a, b) => compareVersion(parseVersion(b.tag_name), parseVersion(a.tag_name)));
    const rel = usable[0];
    if (!rel) return (cached = { ...base, checked: true });
    let asset = pickAsset(rel.assets || [], channel.ext);
    const available = isNewer(rel.tag_name, current);
    if (asset && available) {
      const sums = await fetchSums((rel.assets || []).find(a => a.name.toLowerCase() === 'sha256sums.txt')?.browser_download_url);
      if (sums.get(asset.name)) asset = { ...asset, sha256: sums.get(asset.name) };
    }
    return (cached = { ...base, latest: versionText(parseVersion(rel.tag_name)), available, url: rel.html_url || RELEASES_PAGE,
      notes: String(rel.body || '').slice(0, 4000), checked: true, tag: rel.tag_name, asset });
  } catch (e) {
    return (cached = { ...base, error: String(e.message || e) });
  }
}

// ── التنزيل ──
let active = null;
const sha256Of = file => new Promise((res, rej) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', c => h.update(c)).on('error', rej).on('end', () => res(h.digest('hex')));
});
function prune(keep) {
  try { for (const f of fs.readdirSync(updatesDir())) if (f !== keep && f !== `${keep}.part`) fs.rmSync(path.join(updatesDir(), f), { force: true }); } catch {}
}
async function downloadUpdate(asset, onProgress, fresh = false) {
  if (active) return { ok: false, error: 'ثمّة تنزيل جارٍ' };
  if (!asset || !/^https:\/\/github\.com\//.test(asset.url) || /[\/\\]/.test(asset.name)) return { ok: false, error: 'حزمة غير صالحة' };
  const dest = path.join(updatesDir(), asset.name), part = `${dest}.part`;
  if (fs.existsSync(dest) && fs.statSync(dest).size === asset.size && (!asset.sha256 || (await sha256Of(dest)) === asset.sha256)) {
    prune(asset.name); return { ok: true, file: dest, reused: true };
  }
  let from = 0;
  if (fresh) fs.rmSync(part, { force: true });
  else if (fs.existsSync(part)) { const g = fs.statSync(part).size; if (g > 0 && g < asset.size) from = g; else fs.rmSync(part, { force: true }); }
  const ctrl = new AbortController(); active = ctrl;
  const started = Date.now(); let received = from; let resumed = false;
  try {
    const headers = { 'User-Agent': UA() };
    if (from > 0) headers.Range = `bytes=${from}-`;
    const res = await net.fetch(asset.url, { headers, signal: ctrl.signal });
    if (!res.ok || !res.body) return { ok: false, error: `HTTP ${res.status}` };
    if (from > 0 && res.status !== 206) { from = 0; received = 0; }
    resumed = from > 0;
    const out = fs.createWriteStream(part, { flags: from > 0 ? 'a' : 'w' });
    let last = 0;
    // نسخ القطعة قبل الكتابة: قطع net.fetch تُعاد كتابتها (درس GT-SALAT: ملف بحجم صحيح ومحتوى تالف)
    const meter = new Transform({ transform(chunk, _e, cb) {
      received += chunk.length;
      const now = Date.now();
      if (now - last >= 250 || received === asset.size) {
        last = now;
        const el = (now - started) / 1000;
        onProgress({ received, total: asset.size, percent: asset.size ? Math.min(100, received * 100 / asset.size) : 0, bytesPerSecond: el > 0 ? Math.round((received - from) / el) : 0 });
      }
      cb(null, Buffer.from(chunk));
    } });
    await pipeline(Readable.fromWeb(res.body), meter, out);
    const size = fs.statSync(part).size;
    if (asset.size && size !== asset.size) return { ok: false, error: `الحجم لا يطابق: ${size} بدل ${asset.size}` };
    if (asset.sha256) {
      const got = await sha256Of(part);
      if (got !== asset.sha256) {
        fs.rmSync(part, { force: true });
        if (resumed && !fresh) { active = null; return downloadUpdate(asset, onProgress, true); }
        return { ok: false, error: 'البصمة لا تطابق المنشورة — حُذفت الحزمة' };
      }
    }
    fs.renameSync(part, dest);
    prune(asset.name);
    return { ok: true, file: dest };
  } catch (e) {
    if (ctrl.signal.aborted) return { ok: false, cancelled: true };
    return { ok: false, error: String(e.message || e) };
  } finally { active = null; }
}
const cancelDownload = () => { if (!active) return false; active.abort(); return true; };

// ── التثبيت ──
const pkexec = (bin, args) => new Promise(r => execFile('pkexec', [bin, ...args], { timeout: 600000 }, (e, _o, err) => r(e ? { ok: false, error: String(err || e.message).trim() } : { ok: true })));
async function installUpdate(file) {
  if (!file || !fs.existsSync(file) || path.dirname(file) !== updatesDir()) return { ok: false, error: 'الحزمة غير موجودة' };
  const ch = await detectChannel();
  if (ch.kind === 'appimage') {
    const target = ch.target;
    const cmd = `install -m755 "${file}" "${target}"`;
    try { fs.accessSync(path.dirname(target), fs.constants.W_OK); } catch { return { ok: false, error: 'not-writable', file, manual: true, cmd }; }
    try {
      const staged = `${target}.new`;
      fs.copyFileSync(file, staged); fs.chmodSync(staged, 0o755); fs.renameSync(staged, target);
      return { ok: true, restart: true };
    } catch (e) { return { ok: false, error: String(e.message), file, manual: true, cmd }; }
  }
  if (ch.kind === 'deb') {
    let r = await pkexec('apt-get', ['install', '-y', '--allow-downgrades', file]);
    if (!r.ok) r = await pkexec('dpkg', ['-i', file]);
    return r.ok ? { ok: true, restart: true } : { ok: false, error: r.error, file, manual: true, cmd: `sudo apt install "${file}"` };
  }
  if (ch.kind === 'rpm') {
    for (const [bin, args] of [['dnf', ['install', '-y', file]], ['zypper', ['--non-interactive', 'install', '--allow-unsigned-rpm', file]], ['rpm', ['-U', '--force', file]]]) {
      if ((await pkexec(bin, args)).ok) return { ok: true, restart: true };
    }
    return { ok: false, error: 'تعذّر التثبيت', file, manual: true, cmd: `sudo rpm -U --force "${file}"` };
  }
  return { ok: false, error: ch.kind === 'dev' ? 'dev-build' : 'unknown-packaging', file, manual: true };
}

/** إعادة التشغيل: AppImage عبر صدفة خارج الصورة (app.relaunch يموت مع فكّ تركيبها — درس GT-SALAT) */
function restartApp() {
  const image = process.env.APPIMAGE;
  if (image) {
    spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.3; done; shift; exec "$@"', 'matjari-restart',
      String(process.pid), image, ...process.argv.slice(1)], { detached: true, stdio: 'ignore' }).unref();
  } else app.relaunch();
  app.exit(0);
}

module.exports = {
  checkForUpdate, downloadUpdate, cancelDownload, installUpdate, restartApp, detectChannel,
  reveal: f => shell.showItemInFolder(f), lastInfo: () => cached, RELEASES_PAGE,
  _internals: { parseVersion, compareVersion, isNewer, pickAsset },
};
