/**
 * HtmlPreview — v2.9.7
 *
 * يعرض HTML الفاتورة **نفسه** المرسَل للطابعة داخل iframe، بدل رسم نسخة
 * React منفصلة. النتيجة: المعاينة = المطبوع حرفياً (التنسيق، الشعار،
 * الاسم، الألوان، اللغة).
 *
 * - baseWidthPx: عرض التخطيط الطبيعي للمستند (عرض الورقة).
 * - zoom: تكبير يدوي؛ إن لم يُمرَّر يُصغَّر تلقائياً ليناسب عرض الحاوية.
 * - captureSelector: العنصر الذي يُلتقط كصورة (حفظ PNG / مشاركة Android).
 */

import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

export interface HtmlPreviewHandle {
  /** العنصر داخل iframe المراد التقاطه كصورة */
  getCaptureElement: () => HTMLElement | null;
  /** ارتفاع المحتوى الطبيعي بالبكسل (قبل التكبير/التصغير) */
  getContentHeight: () => number;
  /** ينتظر اكتمال تحميل HTML الحالي داخل iframe (للالتقاط بعد تغيير المحتوى) */
  whenReady: () => Promise<void>;
}

interface Props {
  html: string;
  baseWidthPx: number;
  zoom?: number;
  captureSelector?: string;
  className?: string;
  onContentHeight?: (px: number) => void;
}

/** تحويل mm → px (CSS: 96dpi) */
export const mmToPx = (mm: number) => Math.round(mm * 96 / 25.4);

/** حذف أي سكربت طباعة تلقائية — المعاينة لا تطبع */
const stripScripts = (html: string) => html.replace(/<script[\s\S]*?<\/script>/gi, '');

export const HtmlPreview = forwardRef<HtmlPreviewHandle, Props>(
  ({ html, baseWidthPx, zoom, captureSelector, className = '', onContentHeight }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [contentH, setContentH] = useState(200);
    const [containerW, setContainerW] = useState(0);
    // تتبّع آخر HTML اكتمل تحميله + من ينتظر الجاهزية
    const htmlRef = useRef(html);
    htmlRef.current = html;
    const loadedForRef = useRef<string | null>(null);
    const waitersRef = useRef<Array<() => void>>([]);

    useImperativeHandle(ref, () => ({
      getCaptureElement: () => {
        const doc = iframeRef.current?.contentDocument;
        if (!doc) return null;
        return (captureSelector ? doc.querySelector(captureSelector) : null) as HTMLElement | null || doc.body;
      },
      getContentHeight: () => contentH,
      whenReady: () => new Promise<void>(resolve => {
        if (loadedForRef.current === htmlRef.current) resolve();
        else waitersRef.current.push(resolve);
      }),
    }), [captureSelector, contentH]);

    const measure = useCallback(() => {
      const doc = iframeRef.current?.contentDocument;
      if (!doc?.documentElement) return;
      const h = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight || 0);
      if (h > 0) {
        setContentH(h);
        onContentHeight?.(h);
      }
    }, [onContentHeight]);

    // إعادة القياس عند تحميل الصور (الشعار، QR) داخل المستند
    const handleLoad = useCallback(() => {
      measure();
      const doc = iframeRef.current?.contentDocument;
      doc?.querySelectorAll('img').forEach(img => {
        if (!img.complete) img.addEventListener('load', measure, { once: true });
      });
      (doc as any)?.fonts?.ready?.then?.(measure).catch?.(() => {});
      setTimeout(measure, 300);
      loadedForRef.current = htmlRef.current;
      const w = waitersRef.current; waitersRef.current = [];
      // مهلة قصيرة كي تُرسم الصور (الشعار/QR) قبل الالتقاط
      setTimeout(() => w.forEach(fn => fn()), 150);
    }, [measure]);

    // عرض الحاوية — لحساب التصغير التلقائي على الشاشات الصغيرة
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const update = () => setContainerW(el.clientWidth);
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }, []);

    const fit = containerW > 0 ? Math.min(1, (containerW - 8) / baseWidthPx) : 1;
    const scale = zoom ?? fit;

    return (
      <div ref={containerRef} className={`w-full overflow-auto ${className}`}>
        <div style={{ width: baseWidthPx * scale, height: contentH * scale, margin: '0 auto', position: 'relative' }}>
          <iframe
            ref={iframeRef}
            srcDoc={stripScripts(html)}
            onLoad={handleLoad}
            title="invoice-preview"
            // allow-same-origin فقط: نحتاج الوصول للـ DOM (القياس + التقاط الصورة) ولا سكربتات
            sandbox="allow-same-origin"
            scrolling="no"
            style={{
              position: 'absolute', top: 0, left: 0, border: 'none', background: 'transparent',
              width: baseWidthPx, height: contentH,
              transform: `scale(${scale})`, transformOrigin: 'top left',
            }}
          />
        </div>
      </div>
    );
  }
);
HtmlPreview.displayName = 'HtmlPreview';
