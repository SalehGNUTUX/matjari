/**
 * ReprintModal — معاينة وإعادة طباعة فاتورة من البحث الشامل
 *
 * v2.9.7: المعاينة تعرض HTML الطباعة نفسه (receipt-renderer) داخل iframe
 * ⇒ المعاينة = المطبوع = الصورة المحفوظة (التنسيق، الشعار، الاسم، الألوان، اللغة).
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Printer, Download } from 'lucide-react';
import html2canvas from 'html2canvas';
import { Sale, AppSettings, User, Language } from '../types';
import { printOrShare, saveImage } from '../src/capacitor-bridge';
import { generateReceiptHTML } from '../src/receipt-renderer';
import { qrSvgDataUrl } from '../src/qr-util';
import { HtmlPreview, HtmlPreviewHandle, mmToPx } from './HtmlPreview';

interface ReprintModalProps {
  sale: Sale;
  settings: AppSettings;
  currentUser: User;
  t: any;
  onClose: () => void;
}

export const ReprintModal: React.FC<ReprintModalProps> = ({
  sale, settings, currentUser, t, onClose
}) => {
  const previewRef = useRef<HtmlPreviewHandle>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const isRTL = settings.interfaceLanguage === Language.AR;
  const sellerName = sale.sellerName || currentUser.name || currentUser.username || '';

  const [qr, setQr] = useState('');
  useEffect(() => { setQr(qrSvgDataUrl(sale.id, 160)); }, [sale.id]);
  const html = useMemo(
    () => generateReceiptHTML({ sale, settings, sellerName, qrDataUrl: qr }),
    [sale, settings, sellerName, qr]
  );

  const sz = settings.receiptSize || 'thermal';
  const isTh = sz === 'thermal' || sz === 'thermal58';
  const contentMm = sz === 'thermal58' ? 54 : sz === 'thermal' ? 76 : sz === 'A5' ? 138 : 196;
  const modalMax = isTh ? 'max-w-sm' : sz === 'A5' ? 'max-w-xl' : 'max-w-3xl';

  const handlePrint = async () => {
    setLoading(true); setError('');
    try {
      const r = await printOrShare(html, sale.id, previewRef.current?.getCaptureElement() || undefined);
      if (!r.success) setError(r.error || 'خطأ في الطباعة');
    } catch (e: any) { setError(e.message); }
    setLoading(false);
  };

  const handleSave = async () => {
    const el = previewRef.current?.getCaptureElement();
    if (!el) return;
    setLoading(true); setError('');
    try {
      const canvas = await html2canvas(el, { scale: 3, useCORS: true, backgroundColor: '#ffffff', imageTimeout: 5000 });
      await saveImage(canvas.toDataURL('image/png', 1.0), `فاتورة_${sale.id}.png`);
    } catch (e: any) { setError(e.message); }
    setLoading(false);
  };

  return (
    <div className="fixed inset-0 bg-black/70 z-[9000] flex items-center justify-center p-3" dir={isRTL ? 'rtl' : 'ltr'}>
      <div className={`bg-white dark:bg-gray-800 rounded-2xl w-full ${modalMax} shadow-2xl flex flex-col overflow-hidden`} style={{ maxHeight: '92vh' }}>

        <div className="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-700 flex-shrink-0">
          <h3 className="font-black text-gray-800 dark:text-white text-base">
            {t.receipt_preview || 'معاينة الفاتورة'} #{sale.id}
          </h3>
          <button onClick={onClose} className="text-gray-400 p-1 hover:text-gray-600"><X size={20} /></button>
        </div>

        {error && (
          <div className="mx-4 mt-2 p-2 bg-red-50 border border-red-200 rounded-xl text-red-600 text-xs">{error}</div>
        )}

        {/* المعاينة = HTML الطباعة نفسه */}
        <div className="flex-1 overflow-y-auto p-2 bg-gray-100 dark:bg-gray-900">
          <HtmlPreview ref={previewRef} html={html} baseWidthPx={mmToPx(contentMm) + 24} captureSelector=".c" />
        </div>

        <div className="p-4 border-t border-gray-100 dark:border-gray-700 flex-shrink-0 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <button onClick={handlePrint} disabled={loading}
              className="flex items-center justify-center gap-2 bg-primary text-white py-3 rounded-xl font-bold text-sm disabled:opacity-50">
              {loading ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"/> : <Printer size={15}/>}
              {t.print_receipt || 'طباعة'}
            </button>
            <button onClick={handleSave} disabled={loading}
              className="flex items-center justify-center gap-2 bg-emerald-500 text-white py-3 rounded-xl font-bold text-sm disabled:opacity-50">
              {loading ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"/> : <Download size={15}/>}
              {t.save_receipt || 'حفظ PNG'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
