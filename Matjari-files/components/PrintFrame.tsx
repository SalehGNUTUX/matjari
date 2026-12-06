/**
 * PrintFrame — modal طباعة داخلي يستخدم iframe
 *
 * يحلّ مشكلتي:
 *   1. على Electron: window.open كان يفتح في المتصفح الخارجي
 *   2. على Android: Browser.open كان يُسبّب crash
 *
 * النهج: حقن HTML في iframe مخفي داخل التطبيق نفسه،
 * ثم استدعاء iframe.contentWindow.print() لإظهار dialog طباعة النظام.
 * المستخدم يبقى في التطبيق طوال الوقت.
 */

import React, { useEffect, useRef, useState } from 'react';
import { X, Printer, Download } from 'lucide-react';

interface Props {
  html: string;
  title?: string;
  /** اسم الملف المقترح عند «حفظ كـ PDF» (المتصفح/Electron يأخذه من عنوان الصفحة) */
  fileName?: string;
  onClose: () => void;
  onDownload?: () => void;
}

export const PrintFrame: React.FC<Props> = ({ html, title = 'معاينة الفاتورة', fileName, onClose, onDownload }) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const triggeredAutoPrint = useRef(false);

  // حقن HTML في iframe عند التحميل
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    // إزالة script auto-print من الـ HTML (سنطبع نحن)
    const cleanHTML = html
      .replace(/<script>setTimeout\([^)]*\.print[^<]*<\/script>/gi, '')
      .replace(/<script>[^<]*window\.print[^<]*<\/script>/gi, '');
    const blob = new Blob([cleanHTML], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    iframe.src = url;
    return () => { try { URL.revokeObjectURL(url); } catch {} };
  }, [html]);

  // طباعة تلقائية عند تحميل iframe (مرة واحدة)
  const handleIframeLoad = () => {
    setLoaded(true);
    if (triggeredAutoPrint.current) return;
    triggeredAutoPrint.current = true;
    setTimeout(() => doPrint(), 300);
  };

  // اسم ملف PDF الافتراضي = عنوان الصفحة العليا (Chrome/Electron) أو عنوان الإطار (Firefox).
  // نضبطهما مؤقتاً على رقم الفاتورة ثم نعيد العنوان الأصلي بعد الطباعة/الإغلاق.
  const origTitle = useRef<string | null>(null);
  const restoreTitle = () => {
    if (origTitle.current !== null) { document.title = origTitle.current; origTitle.current = null; }
  };
  useEffect(() => restoreTitle, []);

  const doPrint = () => {
    try {
      const iframe = iframeRef.current;
      if (!iframe?.contentWindow) return;
      if (fileName) {
        const safe = fileName.replace(/[\\/:*?"<>|]+/g, '-').trim();
        if (origTitle.current === null) origTitle.current = document.title;
        document.title = safe;
        try { if (iframe.contentDocument) iframe.contentDocument.title = safe; } catch {}
        iframe.contentWindow.addEventListener('afterprint', restoreTitle, { once: true });
      }
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch (e) {
      console.error('Print error:', e);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/85 z-[10000] flex flex-col" dir="rtl">
      {/* شريط علوي */}
      <div className="bg-white dark:bg-gray-900 px-4 py-3 flex items-center justify-between shadow-lg flex-shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button onClick={onClose}
            className="text-gray-600 hover:text-red-500 transition-colors p-2 -m-2"
            title="إغلاق">
            <X size={24}/>
          </button>
          <h3 className="font-black text-gray-800 dark:text-white text-sm truncate">{title}</h3>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {onDownload && (
            <button onClick={onDownload}
              className="bg-emerald-500 hover:bg-emerald-600 text-white px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5">
              <Download size={14}/> حفظ صورة
            </button>
          )}
          <button onClick={doPrint} disabled={!loaded}
            className="bg-primary hover:bg-primary/90 text-white px-4 py-2 rounded-lg text-xs font-black flex items-center gap-1.5 disabled:opacity-50">
            <Printer size={14}/> طباعة
          </button>
        </div>
      </div>

      {/* iframe المعاينة */}
      <div className="flex-1 overflow-auto bg-gray-300 p-2 sm:p-4">
        <iframe
          ref={iframeRef}
          onLoad={handleIframeLoad}
          className="w-full h-full bg-white shadow-2xl mx-auto block"
          style={{ maxWidth: '900px', minHeight: '100%', border: 'none' }}
          title="invoice-preview"
          sandbox="allow-same-origin allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox"
        />
      </div>

      {/* شريط سفلي للموبايل (للوضوح) */}
      <div className="md:hidden bg-white dark:bg-gray-900 px-4 py-2 flex justify-center gap-2 border-t border-gray-200 dark:border-gray-700 flex-shrink-0">
        <button onClick={onClose}
          className="flex-1 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-200 py-2 rounded-lg text-xs font-bold">
          ↶ رجوع
        </button>
        <button onClick={doPrint} disabled={!loaded}
          className="flex-1 bg-primary text-white py-2 rounded-lg text-xs font-black disabled:opacity-50">
          🖨 طباعة
        </button>
      </div>
    </div>
  );
};
