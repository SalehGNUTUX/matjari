import './index.css';
import './vendor/fontawesome/css/all.min.css'; // Font Awesome Free 6.7.2 (محلي — يعمل دون إنترنت)
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initStore, pruneAudit } from './src/store/yjs-store';
import { startSync, loadSyncConfig } from './src/sync/lan-sync';
import { JoinScreen } from './components/JoinScreen';
import { initAutoBackup } from './src/backup/auto-backup';
import { installAppDialogs } from './components/PasswordDialog';

installAppDialogs();

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Could not find root element');

const root = ReactDOM.createRoot(rootElement);

// v2.9.8: تجهيز التخزين (Y.Doc + IndexedDB) قبل عرض التطبيق.
// أول تشغيل: نسخة احتياطية تلقائية + ترحيل من localStorage + تحقق.
// أي فشل ⇒ يعمل التطبيق بـ localStorage كما في 2.9.7 (لا يتوقف أبداً).
initStore().then(info => {
  if (info.error) console.warn('[store] legacy mode:', info.error);
  // انضمام لمجموعة مزامنة: ننتظر بيانات المجموعة قبل عرض التطبيق
  if (info.joinPending) { root.render(<JoinScreen />); return; }
  if (info.mode === 'yjs') {
    startSync();
    // تقليم سجل العمليات يقوم به جهاز واحد (المركز أو جهاز بلا مزامنة) تفادياً للحذف المزدوج
    const c = loadSyncConfig();
    if (!c || c.role === 'hub') pruneAudit();
  }
  initAutoBackup();
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});
