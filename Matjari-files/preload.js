const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  printInvoice: (html) => ipcRenderer.invoke('print-invoice', html),
  saveFile: (opts) => ipcRenderer.invoke('save-file', opts),
  getPlatform: () => ipcRenderer.invoke('get-platform'),
  syncHubStart: (opts) => ipcRenderer.invoke('sync-hub-start', opts),
  syncHubStop: () => ipcRenderer.invoke('sync-hub-stop'),
  syncHubStatus: () => ipcRenderer.invoke('sync-hub-status'),
  syncDiscover: (ms) => ipcRenderer.invoke('sync-discover', ms),
  backupWrite: (name, json) => ipcRenderer.invoke('backup-write', name, json),
  backupDelete: (name) => ipcRenderer.invoke('backup-delete', name),
  backupDir: () => ipcRenderer.invoke('backup-dir'),
  backupOpenDir: () => ipcRenderer.invoke('backup-open-dir'),
  on: (channel, cb) => {
    const valid = ['print-completed', 'print-failed', 'update-available'];
    if (valid.includes(channel)) ipcRenderer.on(channel, (e, ...a) => cb(e, ...a));
  },
  off: (channel, cb) => {
    ipcRenderer.removeListener(channel, cb);
  }
});

contextBridge.exposeInMainWorld('electron', {
  platform: process.platform,
  isElectron: true
});
