/**
 * Matjari Capacitor Bridge
 * Handles: print (PDF on Android), save image, camera permission
 */

const isNativeAndroid = (): boolean =>
  !!(window as any).Capacitor?.isNativePlatform?.() &&
  (window as any).Capacitor?.getPlatform?.() === 'android';

const isElectron = (): boolean => !!(window as any).electronAPI;

// ─────────────────────────────────────────────────────────────────
// PRINT
// ─────────────────────────────────────────────────────────────────
export const printOrShare = async (
  htmlContent: string,
  saleId: string,
  receiptElement?: HTMLElement   // pass the DOM element for PDF generation
): Promise<{ success: boolean; error?: string }> => {

  // ── Electron / AppImage ───────────────────────────────────────
  // v2.9.7 (fix-9): تم حذف electronAPI.printInvoice لأنه كان يفتح
  // المتصفح الخارجي. الآن Electron يستخدم نفس مسار Web (PrintFrame
  // داخلي في-التطبيق).

  // ── Android — Fix v2.9.7 (revised) ────────────────────────────
  // Browser.open كان ينهار في v2.9.6. الرجوع لـ Share مع PNG/HTML
  // مع توصية للمستخدم باستخدام "Default Print Service" من قائمة Share.
  if (isNativeAndroid()) {
    try {
      const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');

      // محاولة PNG أولاً (أفضل للمشاركة)
      let imageBase64: string | null = null;
      if (receiptElement) {
        try {
          const html2canvas = (await import('html2canvas')).default;
          // العنصر قد يكون داخل iframe المعاينة (نفس HTML الطباعة) — نلتقطه بعرضه الحقيقي
          // بدل 320px ثابتة كانت تقصّ فواتير A4/A5.
          const doc = receiptElement.ownerDocument || document;
          const win = doc.defaultView || window;
          const w = receiptElement.scrollWidth || 320;
          const canvas = await html2canvas(receiptElement, {
            scale: w > 400 ? 2 : 4, useCORS: true, backgroundColor: '#ffffff',
            windowWidth: doc.documentElement.scrollWidth || w, scrollX: 0,
            scrollY: -(win.scrollY || 0), imageTimeout: 5000, allowTaint: true,
          });
          imageBase64 = canvas.toDataURL('image/png', 1.0).split(',')[1];
        } catch {}
      }

      if (imageBase64) {
        const safeName = `invoice-${saleId}.png`.replace(/[^a-zA-Z0-9._-]/g, '_');
        let dir: any = Directory.Documents;
        try {
          await Filesystem.writeFile({ path: safeName, data: imageBase64, directory: dir });
        } catch {
          dir = Directory.Cache;
          await Filesystem.writeFile({ path: safeName, data: imageBase64, directory: dir });
        }
        const { uri } = await Filesystem.getUri({ path: safeName, directory: dir });
        await Share.share({
          title: safeName,
          text: `Matjari Invoice ${saleId}`,
          url: uri,
          dialogTitle: `🖨 ${safeName}`,
        });
        return { success: true };
      }

      // Fallback HTML
      const fname2 = `invoice-${saleId}.html`.replace(/[^a-zA-Z0-9._-]/g, '_');
      await Filesystem.writeFile({
        path: fname2, data: htmlContent,
        directory: Directory.Cache, encoding: Encoding.UTF8,
      });
      const { uri: uri2 } = await Filesystem.getUri({ path: fname2, directory: Directory.Cache });
      await Share.share({
        title: fname2,
        url: uri2,
        dialogTitle: `🖨 ${fname2}`,
      });
      return { success: true };
    } catch (e: any) {
      // إغلاق نافذة المشاركة دون اختيار تطبيق ليس خطأً (كان يظهر «Share canceled» في نقطة البيع)
      if (isShareCancel(e)) return { success: true };
      return { success: false, error: e.message };
    }
  }

  // ── Web / Electron — استخدام PrintFrame داخلي بدلاً من window.open ─
  // يتطلب أن يكون التطبيق سجّل window.__matjariShowPrintModal (في App.tsx)
  const showPrintModal = (window as any).__matjariShowPrintModal;
  if (typeof showPrintModal === 'function') {
    showPrintModal(htmlContent, saleId);
    return { success: true };
  }

  // Fallback أخير لـ Web: blob URL في تبويب جديد
  return webBlobPrint(htmlContent, saleId);
};

function webBlobPrint(
  html: string,
  saleId: string
): { success: boolean; error?: string } {
  try {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url  = URL.createObjectURL(blob);
    const w    = window.open(url, '_blank');
    if (w) { setTimeout(() => URL.revokeObjectURL(url), 30000); return { success: true }; }
    const a = document.createElement('a');
    a.href = url; a.download = `Invoice_${saleId}.html`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}

/** إلغاء المستخدم لنافذة المشاركة في أندرويد ⇒ ليس خطأً */
export const isShareCancel = (e: any) => /cancel/i.test(String(e?.message || e || ''));

// ─────────────────────────────────────────────────────────────────
// SAVE IMAGE
// ─────────────────────────────────────────────────────────────────
// تنظيف اسم الملف إلى ASCII-only لتجنّب فقدان الاسم عبر Android Share
const sanitizeFilename = (filename: string): string => {
  // استبدال الأحرف غير ASCII بـ underscore + الإبقاء على ASCII + الرقم/الحرف العربي يُحوَّل
  return filename
    .replace(/[؀-ۿݐ-ݿ]+/g, 'invoice')  // أحرف عربية → "invoice"
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
};

export const saveImage = async (
  dataUrl: string,
  filename: string
): Promise<{ success: boolean }> => {
  if (isNativeAndroid()) {
    try {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');
      const base64 = dataUrl.split(',')[1];
      const safeName = sanitizeFilename(filename);
      // محاولة Documents directory أولاً (الاسم يُحفظ كما هو)
      let usedDirectory: any = Directory.Documents;
      try {
        await Filesystem.writeFile({ path: safeName, data: base64, directory: usedDirectory });
      } catch {
        usedDirectory = Directory.Cache;
        await Filesystem.writeFile({ path: safeName, data: base64, directory: usedDirectory });
      }
      const { uri } = await Filesystem.getUri({ path: safeName, directory: usedDirectory });
      await Share.share({
        title: safeName,
        text: safeName,
        url: uri,
        dialogTitle: `🖼 حفظ ${safeName}`,
      } as any);
      return { success: true };
    } catch (e) { if (isShareCancel(e)) return { success: true }; /* fallback */ }
  }
  const a = document.createElement('a');
  a.href = dataUrl; a.download = filename; a.click();
  return { success: true };
};

// ─────────────────────────────────────────────────────────────────
// CAMERA PERMISSION
// ─────────────────────────────────────────────────────────────────
export const requestCameraPermission = async (): Promise<boolean> => {
  if (isNativeAndroid()) {
    try {
      const { Camera } = await import('@capacitor/camera');
      const s = await Camera.requestPermissions({ permissions: ['camera'] });
      return s.camera === 'granted';
    } catch { return false; }
  }
  try {
    await navigator.mediaDevices.getUserMedia({ video: true });
    return true;
  } catch { return false; }
};

// ─────────────────────────────────────────────────────────────────
// EXTERNAL LINKS — open in system browser, not WebView
// ─────────────────────────────────────────────────────────────────
export const openExternalLink = async (url: string): Promise<void> => {
  if (isNativeAndroid()) {
    try {
      const { Browser } = await import('@capacitor/browser');
      await Browser.open({ url, presentationStyle: 'popover' });
      return;
    } catch { /* fallback */ }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
};
