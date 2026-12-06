import './index.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initStore } from './src/store/yjs-store';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Could not find root element');

const root = ReactDOM.createRoot(rootElement);

// v2.9.8: تجهيز التخزين (Y.Doc + IndexedDB) قبل عرض التطبيق.
// أول تشغيل: نسخة احتياطية تلقائية + ترحيل من localStorage + تحقق.
// أي فشل ⇒ يعمل التطبيق بـ localStorage كما في 2.9.7 (لا يتوقف أبداً).
initStore().then(info => {
  if (info.error) console.warn('[store] legacy mode:', info.error);
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});
