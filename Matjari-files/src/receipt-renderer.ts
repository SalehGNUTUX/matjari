/**
 * Receipt Renderer — utility مشترك بين POS و ReprintModal
 *
 * يولّد HTML الفاتورة بنفس التصميم بغض النظر عن المصدر،
 * حتى تكون الفاتورة المعاد طباعتها من Search Hub مطابقة تماماً
 * للفاتورة الأصلية من POS.
 *
 * يدعم: 4 مقاسات (thermal/thermal58/A5/A4) + كل النصوص بـ
 * settings.storeLogo + storeName + storeSubtitle + لغة الإيصال.
 */

import { Sale, AppSettings, User, Language } from '../types';
import { getWatermarkHTML } from './watermark';

const truncate = (s: string, n = 18) => s.length > n ? s.slice(0, n - 1) + '…' : s;

/** هروب نصوص المستخدم داخل HTML (أسماء المنتجات/الزبائن/المتجر) */
export const escapeHTML = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** ألوان المتجر — مصدر واحد لكل الفواتير (الإيصال + محرّر الفواتير) */
export const DEFAULT_INVOICE_COLORS = { arc: '#f59e0b', title: '#0284c7', table: '#0284c7', footer: '#0284c7' };

export const getInvoiceColors = (settings: AppSettings) => {
  const c = settings.invoiceColors || {};
  return {
    arc: c.arc || c.accent || DEFAULT_INVOICE_COLORS.arc,
    title: c.title || c.header || c.primary || DEFAULT_INVOICE_COLORS.title,
    table: c.table || c.header || c.primary || DEFAULT_INVOICE_COLORS.table,
    footer: c.footer || c.primary || DEFAULT_INVOICE_COLORS.footer,
  };
};

/** لون بشفافية (يقبل #rgb و #rrggbb) — للخلفيات الفاتحة المشتقّة من لون المتجر */
export const withAlpha = (color: string, a: number): string => {
  let h = (color || '').trim();
  if (/^#[0-9a-f]{3}$/i.test(h)) h = '#' + h.slice(1).split('').map(x => x + x).join('');
  if (!/^#[0-9a-f]{6}$/i.test(h)) return color;
  const n = parseInt(h.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

/** رابط مطلق للخط — كي يعمل داخل iframe المعاينة وإطار الطباعة (srcdoc/blob) */
export const receiptFontURL = (): string => {
  try { return new URL('fonts/Ubuntu Arabic Regular.otf', document.baseURI).href; }
  catch { return './fonts/Ubuntu Arabic Regular.otf'; }
};

// قاموس بسيط لنصوص الإيصال — لكل لغة
type ReceiptStrings = {
  invoice_number: string;
  date: string;
  customer: string;
  walk_in: string;
  seller: string;
  item: string;
  unit_price: string;
  qty: string;
  qty_short: string;
  total: string;
  sale_type: string;
  retail: string;
  wholesale: string;
  halfWholesale: string;
  installment: string;
  subtotal: string;
  discount: string;
  tax: string;
  final_total: string;
  paid: string;
  change: string;
  payment_method: string;
  cash: string;
  card: string;
  debt: string;
  debt_warning: string; // template with {remaining} {cur}
  loyalty: string; // template
  thanks: string;
  invoice_title: string;
};

const RECEIPT_I18N: Record<string, ReceiptStrings> = {
  ar: {
    invoice_number: 'رقم الفاتورة',
    date: 'التاريخ',
    customer: 'الزبون',
    walk_in: 'زبون عابر',
    seller: 'البائع',
    item: 'الصنف',
    unit_price: 'سعر الوحدة',
    qty: 'الكمية',
    qty_short: 'ك',
    total: 'المجموع',
    sale_type: 'نوع البيع',
    retail: 'تجزئة',
    wholesale: 'جملة',
    halfWholesale: 'نصف جملة',
    installment: 'تقسيط',
    subtotal: 'المجموع الفرعي',
    discount: 'الخصم',
    tax: 'الضريبة',
    final_total: 'الإجمالي النهائي',
    paid: 'المدفوع',
    change: 'الباقي للزبون',
    payment_method: 'طريقة الدفع',
    cash: 'نقدي',
    card: 'بطاقة بنكية',
    debt: 'دين',
    debt_warning: '⚠️ هذه الفاتورة دين — المتبقي: {remaining} {cur}',
    loyalty: '⭐ نقاط الولاء: {total} (+{earned} جديدة)',
    thanks: 'شكراً لزيارتكم ونتمنى لكم يوماً سعيداً',
    invoice_title: 'فاتورة بيع',
  },
  en: {
    invoice_number: 'Invoice #',
    date: 'Date',
    customer: 'Customer',
    walk_in: 'Walk-in',
    seller: 'Seller',
    item: 'Item',
    unit_price: 'Unit Price',
    qty: 'Qty',
    qty_short: 'Q',
    total: 'Total',
    sale_type: 'Sale Type',
    retail: 'Retail',
    wholesale: 'Wholesale',
    halfWholesale: 'Half Wholesale',
    installment: 'Installment',
    subtotal: 'Subtotal',
    discount: 'Discount',
    tax: 'Tax',
    final_total: 'Grand Total',
    paid: 'Paid',
    change: 'Change',
    payment_method: 'Payment Method',
    cash: 'Cash',
    card: 'Card',
    debt: 'Debt',
    debt_warning: '⚠️ This is a debt invoice — Remaining: {remaining} {cur}',
    loyalty: '⭐ Loyalty Points: {total} (+{earned} new)',
    thanks: 'Thank you for your visit — Have a great day',
    invoice_title: 'Sales Invoice',
  },
  fr: {
    invoice_number: 'Facture N°',
    date: 'Date',
    customer: 'Client',
    walk_in: 'Client de passage',
    seller: 'Vendeur',
    item: 'Article',
    unit_price: 'Prix Unitaire',
    qty: 'Qté',
    qty_short: 'Q',
    total: 'Total',
    sale_type: 'Type',
    retail: 'Détail',
    wholesale: 'Gros',
    halfWholesale: 'Demi-gros',
    installment: 'Crédit',
    subtotal: 'Sous-total',
    discount: 'Remise',
    tax: 'TVA',
    final_total: 'Total TTC',
    paid: 'Payé',
    change: 'Rendu',
    payment_method: 'Mode de paiement',
    cash: 'Espèces',
    card: 'Carte',
    debt: 'Crédit',
    debt_warning: '⚠️ Facture à crédit — Reste: {remaining} {cur}',
    loyalty: '⭐ Points fidélité: {total} (+{earned} nouveaux)',
    thanks: 'Merci de votre visite — Bonne journée',
    invoice_title: 'Facture de Vente',
  },
};

export const getReceiptStrings = (lang?: Language | string): ReceiptStrings => {
  const code = typeof lang === 'string' ? lang.toLowerCase() : (lang as string)?.toLowerCase() || 'ar';
  return RECEIPT_I18N[code] || RECEIPT_I18N.ar;
};

export type { ReceiptStrings };

export interface RenderReceiptParams {
  sale: Sale;
  settings: AppSettings;
  sellerName?: string;
  qrDataUrl?: string;
  enableWatermark?: boolean; // إن كان true يدرج علامة مائية للتجريبي
}

export const generateReceiptHTML = (params: RenderReceiptParams): string => {
  const { sale, settings, sellerName = '', qrDataUrl = '', enableWatermark = true } = params;

  // اللغة: من settings.receiptLanguage (لا interfaceLanguage)
  const lang = settings.receiptLanguage || settings.interfaceLanguage || Language.AR;
  const T = getReceiptStrings(lang as any);
  const isRTL = (lang as any) === Language.AR || (lang as any) === 'ar';

  const cur = settings.currency || 'MAD';
  const size = settings.receiptSize || 'thermal';
  const isThermal = size === 'thermal' || size === 'thermal58';
  const is58 = size === 'thermal58';
  const pageW = is58 ? '58mm' : size === 'thermal' ? '80mm' : size === 'A5' ? '148mm' : '210mm';
  const contentW = is58 ? '54mm' : size === 'thermal' ? '76mm' : size === 'A5' ? '138mm' : '196mm';
  const baseFs = is58 ? '9px' : isThermal ? '11px' : size === 'A5' ? '12px' : '13px';
  const pad = isThermal ? '3mm' : '10mm';
  const qrSz = is58 ? 64 : isThermal ? 80 : 100;

  const C = getInvoiceColors(settings);
  const tint = withAlpha(C.table, 0.08);
  const storeName = escapeHTML(settings.storeName);
  const storeSubtitle = escapeHTML(settings.storeSubtitle);
  const customerName = escapeHTML(sale.customerName || T.walk_in);
  const seller = escapeHTML(sellerName || sale.sellerName || '');

  const storeLogo = (settings as any).storeLogo;
  const logoHTML = storeLogo
    ? `<img src="${storeLogo}" style="width:${isThermal ? '40px' : '70px'};height:${isThermal ? '40px' : '70px'};object-fit:contain;margin:0 auto 4px;display:block"/>`
    : `<svg width="${isThermal ? '36' : '56'}" height="${isThermal ? '36' : '56'}" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" style="display:block;margin:0 auto"><path d="M32 35V28C32 18 40 10 50 10C60 10 68 18 68 28V35" stroke="${C.table}" stroke-width="8" stroke-linecap="round" fill="none"/><rect x="15" y="35" width="70" height="55" rx="15" fill="${C.table}"/><path d="M40 55L50 65L60 55" stroke="white" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`;

  const stLabel = (st?: string) => {
    switch (st) {
      case 'wholesale': return T.wholesale;
      case 'halfWholesale': return T.halfWholesale;
      case 'installment': return T.installment;
      default: return T.retail;
    }
  };
  const payLabel = sale.paymentMethod === 'cash' ? T.cash : sale.paymentMethod === 'card' ? T.card : T.debt;
  const dateLocale = (lang as any) === Language.AR ? 'ar-MA' : (lang as any) === Language.FR ? 'fr-FR' : 'en-GB';
  const dateStr = new Date(sale.timestamp).toLocaleString(dateLocale);

  // جدول المنتجات
  const itemsRows = sale.items.map(item => {
    const st = stLabel(item.saleType);
    const tot = (item.price * item.quantity).toFixed(2);
    return isThermal
      ? `<tr><td>${escapeHTML(truncate(item.name, is58 ? 12 : 18))}<br><span style="color:#64748b;font-size:${is58 ? '7px' : '8px'}">${st}</span></td><td style="text-align:center">${item.quantity}</td><td style="text-align:end">${tot}</td></tr>`
      : `<tr><td style="font-weight:700">${escapeHTML(item.name)}</td><td style="text-align:center"><span style="background:${tint};color:${C.table};border-radius:4px;padding:1px 6px;font-size:10px">${st}</span></td><td style="text-align:center">${item.quantity}</td><td style="text-align:center">${item.price.toFixed(2)}</td><td style="text-align:end;font-weight:700">${tot} ${cur}</td></tr>`;
  }).join('');

  const tableHTML = isThermal
    ? `<table><thead><tr><th>${T.item}</th><th style="text-align:center">${T.qty_short}</th><th style="text-align:end">${T.total}</th></tr></thead><tbody>${itemsRows}</tbody></table>`
    : `<table><thead><tr><th>${T.item}</th><th style="text-align:center">${T.sale_type}</th><th style="text-align:center">${T.qty}</th><th style="text-align:center">${T.unit_price}</th><th style="text-align:end">${T.total}</th></tr></thead><tbody>${itemsRows}</tbody></table>`;

  const qrBlock = qrDataUrl
    ? `<img src="${qrDataUrl}" width="${qrSz}" height="${qrSz}" style="display:block;margin:0 auto"/>`
    : `<div style="width:${qrSz}px;height:${qrSz}px;background:#f5f5f5;border:1px solid #ddd;display:flex;align-items:center;justify-content:center;font-size:8px;color:#aaa;margin:0 auto">${sale.id}</div>`;

  const taxLine = settings.taxRate ? `<div class="row"><span>${T.tax} (${settings.taxRate}%):</span><span>${(sale.tax || 0).toFixed(2)} ${cur}</span></div>` : '';
  const discountLine = sale.discount > 0 ? `<div class="row"><span>${T.discount}:</span><span style="color:#dc2626">-${sale.discount.toFixed(2)} ${cur}</span></div>` : '';
  const changeLine = sale.changeDue > 0 ? `<div class="row"><span class="bold">${T.change}:</span><span style="color:#059669;font-weight:900">${sale.changeDue.toFixed(2)} ${cur}</span></div>` : '';
  const debtBlock = sale.paymentMethod === 'debt'
    ? `<div class="debt-badge">${T.debt_warning.replace('{remaining}', (sale.total - sale.amountPaid).toFixed(2)).replace('{cur}', cur)}</div>`
    : '';
  const pointsBlock = sale.pointsInfo
    ? `<div style="background:#fef3c7;border:1px dashed #d97706;border-radius:5px;padding:5px;text-align:center;font-size:${isThermal ? '8px' : '11px'};margin:6px 0">${T.loyalty.replace('{total}', sale.pointsInfo.newTotal.toFixed(3)).replace('{earned}', sale.pointsInfo.earned.toFixed(3))}</div>`
    : '';

  const thermalBody = `
<div style="text-align:center;margin-bottom:6px">
  ${logoHTML}
  <div style="font-size:${is58 ? '12px' : '14px'};font-weight:900;color:${C.title};margin-top:3px">${storeName}</div>
  ${storeSubtitle ? `<div style="font-size:8px;color:#666">${storeSubtitle}</div>` : ''}
</div>
<div style="border-top:2px solid ${C.table};margin:5px 0"></div>
<div class="row"><span class="bold">${T.invoice_number}:</span><span style="font-weight:900">#${sale.id}</span></div>
<div class="row"><span class="bold">${T.date}:</span><span>${dateStr}</span></div>
<div class="row"><span class="bold">${T.customer}:</span><span style="font-weight:700">${customerName}</span></div>
<div class="row"><span class="bold">${T.seller}:</span><span>${seller}</span></div>
<div class="divider"></div>
${tableHTML}
<div class="divider"></div>
${discountLine}${taxLine}
<div style="background:${tint};border:2px solid ${C.table};border-radius:6px;padding:6px;text-align:center;margin:6px 0">
  <div style="font-size:9px;color:#555">${T.final_total}</div>
  <div style="font-size:${is58 ? '16px' : '20px'};font-weight:900;color:${C.table}">${sale.total.toFixed(2)} ${cur}</div>
</div>
<div class="row"><span class="bold">${T.paid}:</span><span>${sale.amountPaid.toFixed(2)} ${cur}</span></div>
${changeLine}
<div class="row"><span class="bold">${T.payment_method}:</span><span>${payLabel}</span></div>
${debtBlock}${pointsBlock}
<div style="text-align:center;margin:8px 0">
  ${qrBlock}
  <div style="font-size:8px;color:#555;font-family:monospace;margin-top:3px">${sale.id}</div>
</div>
<div style="border-top:1px dashed #bbb;margin:4px 0"></div>
<div style="text-align:center;font-size:8px;color:${C.footer}"><span style="color:${C.arc}">♥</span> ${T.thanks}<br><span style="color:#666">© ${new Date().getFullYear()} ${storeName}</span></div>`;

  const a4a5Body = `
<div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid ${C.table};padding-bottom:14px;margin-bottom:14px">
  <div style="text-align:center">
    ${logoHTML}
    <div style="font-size:22px;font-weight:900;color:${C.title};margin-top:6px">${storeName}</div>
    ${storeSubtitle ? `<div style="font-size:11px;color:#666">${storeSubtitle}</div>` : ''}
  </div>
  <div style="text-align:${isRTL ? 'left' : 'right'}">
    <div style="font-size:${size === 'A4' ? '30px' : '22px'};font-weight:900;color:${C.title}">${T.invoice_title}</div>
    <div style="font-size:${size === 'A4' ? '16px' : '13px'};font-weight:700;color:#333;margin-top:4px">#${sale.id}</div>
    <div style="font-size:11px;color:#666;margin-top:2px">${dateStr}</div>
  </div>
</div>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:14px">
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px">
    <div style="color:#64748b;font-size:9px;text-transform:uppercase;letter-spacing:.5px">${T.customer}</div>
    <div style="font-weight:900;font-size:13px;margin-top:3px">${customerName}</div>
  </div>
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px">
    <div style="color:#64748b;font-size:9px;text-transform:uppercase;letter-spacing:.5px">${T.seller}</div>
    <div style="font-weight:900;font-size:13px;margin-top:3px">${seller}</div>
  </div>
  <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px">
    <div style="color:#64748b;font-size:9px;text-transform:uppercase;letter-spacing:.5px">${T.payment_method}</div>
    <div style="font-weight:900;font-size:13px;margin-top:3px">${payLabel}</div>
  </div>
</div>
${tableHTML}
<div style="display:flex;justify-content:flex-end;margin-top:16px">
  <div style="width:${size === 'A4' ? '280px' : '220px'}">
    ${sale.discount > 0 ? `<div class="row"><span>${T.subtotal}:</span><span>${sale.subtotal.toFixed(2)} ${cur}</span></div>` : ''}
    ${discountLine}${taxLine}
    <div style="background:${tint};border:2px solid ${C.table};border-radius:8px;padding:10px;text-align:center;margin:8px 0">
      <div style="font-size:10px;color:#555">${T.final_total}</div>
      <div style="font-size:${size === 'A4' ? '28px' : '22px'};font-weight:900;color:${C.table}">${sale.total.toFixed(2)} ${cur}</div>
    </div>
    <div class="row"><span class="bold">${T.paid}:</span><span style="font-weight:700">${sale.amountPaid.toFixed(2)} ${cur}</span></div>
    ${changeLine}
  </div>
</div>
${debtBlock}${pointsBlock}
<div style="border-top:1px solid #e2e8f0;margin-top:20px;padding-top:12px;display:flex;justify-content:space-between;align-items:center">
  <div style="font-size:10px;color:${C.footer}"><span style="color:${C.arc}">♥</span> ${T.thanks}<br><span style="color:#666">© ${new Date().getFullYear()} ${storeName} — MATJARI POS</span></div>
  <div style="text-align:center">
    ${qrBlock}
    <div style="font-size:8px;color:#555;font-family:monospace;margin-top:3px">${sale.id}</div>
  </div>
</div>`;

  const watermarkHTML = enableWatermark ? getWatermarkHTML(0) : '';

  // ── تحسينات CSS للطباعة على ورق أكبر (Android Print Framework يفرض A4/A5 أحياناً) ──
  // المبدأ: body بدون عرض ثابت — الـ container يتمركز ويبقى بعرض pageW.
  // عند طباعة thermal 80mm على ورق A5 (148mm) يبقى المحتوى منسّقاً بدلاً من تشوّهه.
  return `<!DOCTYPE html><html dir="${isRTL ? 'rtl' : 'ltr'}" lang="${(lang as any) || 'ar'}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHTML(sale.id)}</title>
<style>
@font-face{font-family:'UbuntuAr';src:url('${receiptFontURL()}') format('opentype')}
*{margin:0;padding:0;box-sizing:border-box;font-family:'UbuntuAr','Cairo','Segoe UI',sans-serif}
html,body{background:#fff;color:#111;font-size:${baseFs};-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{display:flex;justify-content:center;align-items:flex-start;min-height:100vh}
.c{width:100%;max-width:${contentW};padding:${pad};margin:0 auto;background:#fff}
.bold{font-weight:700}
.divider{border-top:1px dashed #bbb;margin:4px 0}
.row{display:flex;justify-content:space-between;margin:${isThermal ? '2px' : '5px'} 0;font-size:${isThermal ? '10px' : baseFs}}
.debt-badge{background:#fef2f2;border:1px solid #dc2626;border-radius:6px;padding:${isThermal ? '4px' : '8px'};text-align:center;color:#dc2626;font-weight:700;font-size:${isThermal ? '10px' : '12px'};margin:${isThermal ? '5px' : '10px'} 0}
table{width:100%;border-collapse:collapse;font-size:${isThermal ? (is58 ? '8px' : '9px') : '11px'};margin-top:4px}
th{background:${tint};border-bottom:2px solid ${C.table};padding:${isThermal ? '3px' : '7px 8px'};text-align:start;font-weight:700;color:${C.table}}
td{padding:${isThermal ? '3px' : '6px 8px'};border-bottom:1px dashed #e5e7eb;vertical-align:middle}
img{max-width:100%;height:auto}
/* تخصيصات الطباعة */
@page{size:${pageW} ${isThermal ? 'auto' : '297mm'};margin:${isThermal ? '2mm' : '8mm'}}
@media print{
  body{display:block;min-height:0}
  .c{width:${contentW};max-width:${contentW};padding:${isThermal ? '1mm' : '4mm'};margin:0 auto}
  .no-print{display:none}
}
/* للشاشة (المعاينة في iframe): مركّز ومُحاط بظل */
@media screen{
  body{background:#f3f4f6;padding:8px}
  .c{box-shadow:0 4px 24px rgba(0,0,0,0.08);border-radius:4px;margin:8px auto}
}
</style></head><body>
${watermarkHTML}
<div class="c">
${isThermal ? thermalBody : a4a5Body}
</div>
</body></html>`;
};
