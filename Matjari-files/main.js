const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } = require('electron');
const path = require('path');
const fs   = require('fs');
const os   = require('os');

// ─── Linux Wayland ──────────────────────────────────────────────
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('use-gl', 'swiftshader');
app.commandLine.appendSwitch('disable-gpu-sandbox');

// ─── Portable mode ──────────────────────────────────────────────
const isPortable = process.env.PORTABLE_EXECUTABLE_DIR;
if (isPortable) {
  const portableDir = path.join(path.dirname(process.execPath), 'MatjariData');
  if (!fs.existsSync(portableDir)) fs.mkdirSync(portableDir, { recursive: true });
  app.setPath('userData', portableDir);
}

let mainWindow = null;

// ─── PRINT (AppImage-safe) ──────────────────────────────────────
// Strategy: write HTML to a temp file → open with system browser (xdg-open)
// This is the most reliable approach for AppImage on Linux.
// The system browser (Firefox / Chrome) handles the print dialog natively.
ipcMain.handle('print-invoice', async (event, htmlContent) => {
  try {
    const tmpPath = path.join(os.tmpdir(), `matjari-invoice-${Date.now()}.html`);
    fs.writeFileSync(tmpPath, htmlContent, 'utf-8');

    // shell.openPath uses xdg-open on Linux → opens in default browser
    const err = await shell.openPath(tmpPath);
    if (err) {
      // Fallback: try shell.openExternal with file:// URL
      await shell.openExternal(`file://${tmpPath}`);
    }

    // Clean up temp file after delay
    setTimeout(() => { try { fs.unlinkSync(tmpPath); } catch {} }, 60000);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── Save file ──────────────────────────────────────────────────
ipcMain.handle('save-file', async (event, { content, filename, filters }) => {
  try {
    const { filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: filename,
      filters: filters || [{ name: 'All Files', extensions: ['*'] }]
    });
    if (filePath) {
      fs.writeFileSync(filePath, content, 'utf-8');
      return { success: true, path: filePath };
    }
    return { success: false, cancelled: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ─── LAN sync hub (v2.9.8) ──────────────────────────────────────
// هذا الجهاز يصبح «مركز» المزامنة: خادم مرحّل أعمى (الرسائل مشفّرة طرفياً)
// + يقدّم التطبيق نفسه للمتصفحات في الشبكة.
let relay = null;
ipcMain.handle('sync-hub-start', async (_e, opts = {}) => {
  try {
    const { startRelay } = require('./sync-relay');
    if (relay && opts.port && relay.port !== opts.port) { await relay.close(); relay = null; }
    if (!relay) relay = await startRelay({ port: opts.port, name: opts.name, staticDir: path.join(__dirname, 'dist'), log: m => console.log('[sync]', m) });
    relay.setInfo({ name: opts.name || '' });
    return { ok: true, port: relay.port, addresses: require('./sync-relay').lanAddresses() };
  } catch (err) {
    return { ok: false, error: err.code === 'EADDRINUSE' ? 'المنفذ مستخدم من برنامج آخر' : err.message };
  }
});
ipcMain.handle('sync-hub-stop', async () => {
  if (relay) { await relay.close(); relay = null; }
  return { ok: true };
});
// اكتشاف المراكز في الشبكة (نداءات UDP) + عناوين هذا الجهاز (لمسح الشبكة إن لم يصل نداء)
ipcMain.handle('sync-discover', async (_e, ms) => {
  const r = require('./sync-relay');
  const hubs = await r.discoverHubs(Math.min(Math.max(Number(ms) || 3500, 500), 10000));
  return { hubs, addresses: r.lanAddresses() };
});
ipcMain.handle('sync-hub-status', () => relay
  ? { running: true, port: relay.port, addresses: require('./sync-relay').lanAddresses(), ...relay.stats() }
  : { running: false });

// ─── Auto backups (v2.9.8) — نسخة ملف لكل نسخة تلقائية ─────────
const backupDir = () => {
  const d = path.join(app.getPath('userData'), 'backups');
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
};
const safeBackupName = (n) => /^[\w.-]+\.json$/.test(n) ? n : null;
ipcMain.handle('backup-write', (_e, name, json) => {
  const n = safeBackupName(name); if (!n) return { ok: false };
  try { fs.writeFileSync(path.join(backupDir(), n), json, 'utf-8'); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('backup-delete', (_e, name) => {
  const n = safeBackupName(name); if (!n) return { ok: false };
  try { fs.unlinkSync(path.join(backupDir(), n)); } catch {}
  return { ok: true };
});
ipcMain.handle('backup-dir', () => backupDir());
ipcMain.handle('backup-open-dir', () => shell.openPath(backupDir()));

// ─── Misc ────────────────────────────────────────────────────────
ipcMain.handle('get-platform',    () => process.platform);
ipcMain.handle('get-app-version', () => app.getVersion());

// ─── التحديث من داخل التطبيق (v2.9.10 — updater.js) ─────────────
const updater = require('./updater');
let lastAsset = null;
ipcMain.handle('update-check', async (_e, opts = {}) => {
  const r = await updater.checkForUpdate({ allowPrerelease: !!opts.allowPrerelease });
  lastAsset = r.asset || null;
  return r;
});
// التنزيل لا يقبل رابطاً من الواجهة — فقط الحزمة التي وجدها آخر فحص
ipcMain.handle('update-download', async (e) => {
  if (!lastAsset) return { ok: false, error: 'لا توجد حزمة — افحص أولاً' };
  return updater.downloadUpdate(lastAsset, p => { try { e.sender.send('update-progress', p); } catch {} });
});
ipcMain.handle('update-cancel', () => updater.cancelDownload());
ipcMain.handle('update-install', (_e, file) => updater.installUpdate(file));
ipcMain.handle('update-restart', () => updater.restartApp());
ipcMain.handle('update-reveal', (_e, file) => updater.reveal(file));
ipcMain.handle('open-external', (_e, url) => {
  if (/^https:\/\/(github\.com|codeberg\.org|gnutux\.codeberg\.page|salehgnutux\.github\.io)\//.test(String(url))) return shell.openExternal(url);
});

// ─── Main window ────────────────────────────────────────────────
function createWindow() {
  const iconPath = path.join(__dirname, 'public', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1280, height: 800,
    minWidth: 360, minHeight: 600,
    icon: iconPath,
    title: 'MATJARI | متجري',
    backgroundColor: '#0a0f1a',
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      webSecurity: false,
      allowRunningInsecureContent: true
    }
  });

  if (process.platform === 'linux' && fs.existsSync(iconPath)) {
    try { mainWindow.setIcon(nativeImage.createFromPath(iconPath)); } catch {}
  }

  // Permissions
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(['media','camera','microphone','notifications','clipboard-read','clipboard-write'].includes(permission));
  });
  mainWindow.webContents.session.setPermissionCheckHandler(() => true);

  mainWindow.loadFile(path.join(__dirname, 'dist', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
