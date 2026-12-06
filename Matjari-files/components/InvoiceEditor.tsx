import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  FileText, Plus, Trash2, Eye, Printer, Save, X, Search, User as UserIcon,
  Package, Calendar, DollarSign, Edit2, Copy, Database, FilePlus, AlertCircle,
  RotateCcw, Shield, Camera, ScanLine
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import {
  CustomInvoice, CustomInvoiceItem, Customer, Product, Sale, Debt,
  SupplierInvoice, AppSettings, User, Language
} from '../types';
import { printOrShare } from '../src/capacitor-bridge';
import { BarcodeScanner } from './BarcodeScanner';

interface InvoiceEditorProps {
  customInvoices: CustomInvoice[];
  setCustomInvoices: React.Dispatch<React.SetStateAction<CustomInvoice[]>>;
  customers: Customer[];
  products: Product[];
  sales: Sale[];
  supplierInvoices: SupplierInvoice[];
  debts: Debt[];
  settings: AppSettings;
  currentUser: User;
  t?: any;
  initialSaleId?: string | null;
  onConsumeInitialSaleId?: () => void;
}

type ViewKey = 'new' | 'list';
type PaymentMethod = 'cash' | 'card' | 'debt' | 'transfer';

const blankItem = (): CustomInvoiceItem => ({
  productName: '', details: '', quantity: 1, unitPrice: 0, discount: 0, taxRate: 0, total: 0
});

const computeItem = (it: CustomInvoiceItem): CustomInvoiceItem => {
  const gross = (it.quantity || 0) * (it.unitPrice || 0);
  const netBeforeTax = Math.max(0, gross - (it.discount || 0));
  const tax = netBeforeTax * (it.taxRate || 0) / 100;
  return { ...it, total: netBeforeTax + tax };
};

export const InvoiceEditor: React.FC<InvoiceEditorProps> = ({
  customInvoices, setCustomInvoices, customers, products, sales, supplierInvoices, debts,
  settings, currentUser, t = {}, initialSaleId, onConsumeInitialSaleId
}) => {
  const isRTL = settings.interfaceLanguage === Language.AR;
  const cur = settings.currency;
  const isAdmin = currentUser.role === 'admin';

  const [view, setView] = useState<ViewKey>('list');
  const [editingId, setEditingId] = useState<string | null>(null);

  // ─── Form state ─────────────────────────────────────────────
  const initialForm = (): Omit<CustomInvoice, 'id' | 'createdBy' | 'createdAt'> => ({
    invoiceNumber: `INV-${Date.now().toString().slice(-6)}`,
    date: Date.now(),
    paymentMethod: 'cash',
    customer: { name: '', phone: '', email: '', address: '', taxId: '' },
    items: [blankItem()],
    subtotal: 0,
    totalDiscount: 0,
    totalTax: 0,
    total: 0,
    notes: '',
    terms: settings.invoiceTerms || '',
    sourceType: 'manual',
  });
  const [form, setForm] = useState(initialForm());
  const [search, setSearch] = useState('');

  // ─── Pickers ───────────────────────────────────────────────
  const [customerPicker, setCustomerPicker] = useState(false);
  const [productPicker, setProductPicker] = useState<number | null>(null);
  const [sourcePicker, setSourcePicker] = useState<'sale' | 'supplierInvoice' | 'debt' | null>(null);
  const [previewInvoice, setPreviewInvoice] = useState<CustomInvoice | null>(null);
  const [previewPaper, setPreviewPaper] = useState<'A4' | 'A5'>(settings.invoicePaperSize || 'A4');
  const [zoom, setZoom] = useState(0.65);
  const previewRef = useRef<HTMLDivElement>(null);
  const pageContentRef = useRef<HTMLDivElement>(null);

  // عدّاد صفحات فعلي من DOM
  const [actualPageCount, setActualPageCount] = useState(1);
  useEffect(() => {
    if (!previewInvoice) { setActualPageCount(1); return; }
    const t = setTimeout(() => {
      const el = pageContentRef.current;
      if (!el) return;
      // scrollHeight لا يتأثر بـ transform: scale
      const realHeightPx = el.scrollHeight;
      const pageHeightMm = previewPaper === 'A5' ? 210 : 297;
      const pxPerMm = 96 / 25.4; // ≈ 3.78
      // إضافة هامش أمان 5mm (لتجنّب القطع على حواف الصفحات)
      const safetyMm = 5;
      const pages = Math.max(1, Math.ceil(realHeightPx / ((pageHeightMm - safetyMm) * pxPerMm)));
      setActualPageCount(pages);
    }, 80);
    return () => clearTimeout(t);
  }, [previewInvoice, previewPaper, zoom]);

  // ─── Undo toast ────────────────────────────────────────────
  const [undoDelete, setUndoDelete] = useState<{
    type: 'invoice' | 'item';
    data: any;
    timer: any;
    timeLeft: number;
  } | null>(null);
  useEffect(() => {
    if (!undoDelete) return;
    const iv = setInterval(() => setUndoDelete(p =>
      p ? (p.timeLeft <= 1 ? (clearInterval(p.timer), null) : { ...p, timeLeft: p.timeLeft - 1 }) : null
    ), 1000);
    return () => clearInterval(iv);
  }, [undoDelete]);

  // ─── modal كلمة المرور لحذف الفاتورة المحرّرة ──────────────
  const [delPassModal, setDelPassModal] = useState<{ inv: CustomInvoice; input: string; wrong: boolean } | null>(null);

  // ─── ماسح QR لاستيراد فاتورة POS ──────────────────────────
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanFlash, setScanFlash] = useState<{ ok: boolean; msg: string } | null>(null);

  const findAndImportById = (code: string): boolean => {
    const trimmed = code.trim();
    // ابحث في sales أولاً
    const sale = sales.find(s => s.id === trimmed || s.id.endsWith(trimmed));
    if (sale) {
      importFromSale(sale);
      setScanFlash({ ok: true, msg: `${t.imported_from_sale || 'تم الاستيراد من فاتورة المبيعات'}: ${sale.id}` });
      setTimeout(() => setScanFlash(null), 2500);
      return true;
    }
    // ثم في supplierInvoices
    const sinv = supplierInvoices.find(s => s.id === trimmed || (s.invoiceNumber && s.invoiceNumber === trimmed));
    if (sinv) {
      importFromSupplierInvoice(sinv);
      setScanFlash({ ok: true, msg: `${t.imported_from_purchase || 'تم الاستيراد من فاتورة شراء'}: ${sinv.invoiceNumber || sinv.id}` });
      setTimeout(() => setScanFlash(null), 2500);
      return true;
    }
    // ثم في customInvoices للنسخ
    const cinv = customInvoices.find(c => c.id === trimmed || c.invoiceNumber === trimmed);
    if (cinv) {
      duplicateInvoice(cinv);
      setScanFlash({ ok: true, msg: `${t.imported_from_custom || 'تم نسخ فاتورة محرّرة'}: ${cinv.invoiceNumber}` });
      setTimeout(() => setScanFlash(null), 2500);
      return true;
    }
    setScanFlash({ ok: false, msg: `${t.not_found_id || 'لم يُعثر على فاتورة بهذا الرقم'}: ${trimmed}` });
    setTimeout(() => setScanFlash(null), 3000);
    return false;
  };

  // استيراد تلقائي عند تمرير initialSaleId
  useEffect(() => {
    if (!initialSaleId) return;
    const sale = sales.find(s => s.id === initialSaleId);
    if (sale) {
      importFromSale(sale);
      setScanFlash({ ok: true, msg: `${t.imported_from_search || 'تم الاستيراد من البحث الشامل'}: ${sale.id}` });
      setTimeout(() => setScanFlash(null), 2500);
    }
    onConsumeInitialSaleId?.();
  }, [initialSaleId]);

  // HID scanner عام (يعمل فقط عندما لا يكون input مركّزاً)
  useEffect(() => {
    if (!settings.enableHIDScanner && settings.enableHIDScanner !== undefined) return;
    let buffer = '';
    let lastTime = 0;
    const handler = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const tag = active?.tagName;
      // تجاهل إذا المستخدم يكتب في حقل
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active?.isContentEditable) return;
      const now = Date.now();
      if (now - lastTime > 200) buffer = '';
      lastTime = now;
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (buffer.length >= 4) { e.preventDefault(); findAndImportById(buffer); }
        buffer = '';
        return;
      }
      if (e.key.length === 1) buffer += e.key;
      // auto-process بعد 100ms من السكون لمسح بدون Enter
      setTimeout(() => {
        if (Date.now() - lastTime >= 95 && buffer.length >= 8) {
          findAndImportById(buffer);
          buffer = '';
        }
      }, 100);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [sales, supplierInvoices, customInvoices, settings.enableHIDScanner]);

  const pageCount = actualPageCount;
  const paperDims = previewPaper === 'A4' ? '210×297mm' : '148×210mm';

  // ─── Computed totals ───────────────────────────────────────
  const totals = useMemo(() => {
    let subtotal = 0, totalDiscount = 0, totalTax = 0;
    form.items.forEach(it => {
      const gross = (it.quantity || 0) * (it.unitPrice || 0);
      const netBeforeTax = Math.max(0, gross - (it.discount || 0));
      const tax = netBeforeTax * (it.taxRate || 0) / 100;
      subtotal += gross;
      totalDiscount += (it.discount || 0);
      totalTax += tax;
    });
    return { subtotal, totalDiscount, totalTax, total: subtotal - totalDiscount + totalTax };
  }, [form.items]);

  // ─── Item ops ──────────────────────────────────────────────
  const addItem = () => setForm(p => ({ ...p, items: [...p.items, blankItem()] }));
  const removeItem = (i: number) => {
    const removed = form.items[i];
    setForm(p => ({ ...p, items: p.items.filter((_, idx) => idx !== i) }));
    if (undoDelete?.timer) clearInterval(undoDelete.timer);
    const timer = setInterval(() => {}, 1000);
    setUndoDelete({ type: 'item', data: { item: removed, index: i }, timer, timeLeft: 5 });
  };
  const restoreLastDelete = () => {
    if (!undoDelete) return;
    if (undoDelete.timer) clearInterval(undoDelete.timer);
    if (undoDelete.type === 'invoice') {
      setCustomInvoices(prev => [undoDelete.data, ...prev]);
    } else if (undoDelete.type === 'item') {
      setForm(p => ({
        ...p,
        items: [
          ...p.items.slice(0, undoDelete.data.index),
          undoDelete.data.item,
          ...p.items.slice(undoDelete.data.index),
        ],
      }));
    }
    setUndoDelete(null);
  };
  const updateItem = (i: number, patch: Partial<CustomInvoiceItem>) =>
    setForm(p => ({ ...p, items: p.items.map((it, idx) => idx === i ? computeItem({ ...it, ...patch }) : it) }));

  // ─── Customer pick ─────────────────────────────────────────
  const pickCustomer = (c: Customer) => {
    setForm(p => ({
      ...p,
      customer: {
        id: c.id, name: c.name, phone: c.phone || '', email: c.email || '',
        address: c.address || '', taxId: (c as any).taxId || ''
      }
    }));
    setCustomerPicker(false);
  };

  // ─── Product pick (into item slot) ─────────────────────────
  const pickProduct = (idx: number, p: Product) => {
    updateItem(idx, { productId: p.id, productName: p.name, unitPrice: p.price });
    setProductPicker(null);
  };

  // ─── Source pick (sale/supplierInvoice/debt) ───────────────
  const importFromSale = (s: Sale) => {
    const c = customers.find(cu => cu.id === s.customerId);
    setForm(_ => ({
      ...initialForm(),
      invoiceNumber: `INV-${Date.now().toString().slice(-6)}`,
      paymentMethod: s.paymentMethod === 'debt' ? 'debt' : s.paymentMethod === 'card' ? 'card' : 'cash',
      customer: c ? { id: c.id, name: c.name, phone: c.phone || '', email: c.email || '', address: c.address || '', taxId: '' }
                  : { name: s.customerName || '', phone: '', email: '', address: '', taxId: '' },
      items: s.items.map(it => computeItem({
        productId: it.id, productName: it.name, details: it.saleType || '',
        quantity: it.quantity, unitPrice: it.price, discount: 0, taxRate: 0, total: 0
      })),
      sourceType: 'sale', sourceId: s.id, notes: `استيراد من فاتورة المبيعات ${s.id}`,
    }));
    setSourcePicker(null);
    setView('new');
  };

  const importFromSupplierInvoice = (si: SupplierInvoice) => {
    setForm(_ => ({
      ...initialForm(),
      invoiceNumber: `INV-${Date.now().toString().slice(-6)}`,
      paymentMethod: si.paymentMethod === 'debt' ? 'debt' : si.paymentMethod === 'card' ? 'card' : 'cash',
      customer: { name: si.supplierName, phone: '', email: '', address: '', taxId: '' },
      items: si.items.map(it => computeItem({
        productId: it.productId, productName: it.productName, details: '',
        quantity: it.quantity, unitPrice: it.unitCost,
        discount: 0, taxRate: si.taxRate || 0, total: 0
      })),
      sourceType: 'supplierInvoice', sourceId: si.id, notes: `استيراد من فاتورة شراء ${si.invoiceNumber || si.id}`,
    }));
    setSourcePicker(null);
    setView('new');
  };

  const importFromDebt = (d: Debt) => {
    const c = customers.find(cu => cu.id === d.customerId);
    setForm(_ => ({
      ...initialForm(),
      invoiceNumber: `INV-${Date.now().toString().slice(-6)}`,
      paymentMethod: 'debt',
      customer: c ? { id: c.id, name: c.name, phone: c.phone || '', email: c.email || '', address: c.address || '', taxId: '' }
                  : { name: d.customerName, phone: d.customerPhone || '', email: '', address: '', taxId: '' },
      items: [computeItem({
        productName: t.outstanding_debt || 'دين مستحق',
        details: d.notes || '',
        quantity: 1, unitPrice: d.remainingAmount, discount: 0, taxRate: 0, total: 0
      })],
      sourceType: 'debt', sourceId: d.id, notes: `استيراد من سجل الديون`,
    }));
    setSourcePicker(null);
    setView('new');
  };

  // ─── Save / Update ─────────────────────────────────────────
  const saveInvoice = () => {
    if (!form.customer.name.trim()) { alert(t.customer_name_required || 'اسم العميل مطلوب'); return; }
    const valid = form.items.filter(it => it.productName.trim() && it.quantity > 0);
    if (!valid.length) { alert(t.add_invoice_items || 'أضف عنصراً واحداً على الأقل'); return; }
    const finalForm = { ...form, items: valid, ...totals };
    if (editingId) {
      setCustomInvoices(prev => prev.map(inv => inv.id === editingId
        ? { ...finalForm, id: editingId, createdBy: inv.createdBy, createdAt: inv.createdAt }
        : inv));
    } else {
      const inv: CustomInvoice = {
        ...finalForm,
        id: `CINV_${Date.now()}`,
        createdBy: currentUser.id,
        createdAt: Date.now(),
      };
      setCustomInvoices(prev => [inv, ...prev]);
    }
    setForm(initialForm());
    setEditingId(null);
    setView('list');
  };

  const editInvoice = (inv: CustomInvoice) => {
    setForm({
      invoiceNumber: inv.invoiceNumber, date: inv.date, paymentMethod: inv.paymentMethod,
      customer: { ...inv.customer }, items: inv.items.map(it => ({ ...it })),
      subtotal: inv.subtotal, totalDiscount: inv.totalDiscount, totalTax: inv.totalTax, total: inv.total,
      notes: inv.notes || '', terms: inv.terms || '',
      sourceType: inv.sourceType, sourceId: inv.sourceId,
    });
    setEditingId(inv.id);
    setView('new');
  };

  const performDeleteInvoice = (inv: CustomInvoice) => {
    setCustomInvoices(prev => prev.filter(i => i.id !== inv.id));
    setPreviewInvoice(null);
    if (undoDelete?.timer) clearInterval(undoDelete.timer);
    const timer = setInterval(() => {}, 1000);
    setUndoDelete({ type: 'invoice', data: inv, timer, timeLeft: 5 });
  };
  const deleteInvoice = (id: string) => {
    if (!isAdmin) return;
    const inv = customInvoices.find(i => i.id === id);
    if (!inv) return;
    if (settings.security?.confirmDeleteCustomInvoice) {
      setDelPassModal({ inv, input: '', wrong: false });
    } else {
      performDeleteInvoice(inv);
    }
  };

  const duplicateInvoice = (inv: CustomInvoice) => {
    editInvoice({ ...inv, id: '', invoiceNumber: `INV-${Date.now().toString().slice(-6)}`, date: Date.now() });
    setEditingId(null); // كنسخة جديدة
  };

  // ─── Generate styled HTML for print ────────────────────────
  const generateInvoiceHTML = (inv: CustomInvoice, qrDataUrl: string, paperOverride?: 'A4' | 'A5'): string => {
    const esc = (s: string) => (s || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
    const storeLogo = (settings as any).storeLogo;
    const c = settings.invoiceColors || {};
    const arcColor = c.arc || c.accent || '#f59e0b';
    const titleColor = c.title || c.header || c.primary || '#0284c7';
    const tableColor = c.table || c.header || c.primary || '#0284c7';
    const footerColor = c.footer || c.primary || '#0284c7';
    const arcPos = settings.invoiceArcPosition || 'left';
    const paperSize = paperOverride || settings.invoicePaperSize || 'A4';
    const isA5 = paperSize === 'A5';
    const pageW = isA5 ? '148mm' : '210mm';
    const pageH = isA5 ? '210mm' : '297mm';
    // مقاسات مدمجة (يأخذ الجدول معظم المساحة)
    const arcW = isA5 ? '30mm' : '40mm';
    const arcH = isA5 ? '26mm' : '34mm';
    const footH = isA5 ? '14mm' : '17mm';
    const pageSidePad = isA5 ? '10mm' : '14mm';
    const titleFs = isA5 ? '20pt' : '28pt';
    const bodyFs = isA5 ? '8pt' : '9pt';

    const logoSvg = `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%"><path d="M32 35V28C32 18 40 10 50 10C60 10 68 18 68 28V35" stroke="${tableColor}" stroke-width="8" stroke-linecap="round" fill="none"/><rect x="15" y="35" width="70" height="55" rx="15" fill="${tableColor}"/><path d="M40 55L50 65L60 55" stroke="white" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`;
    const payLabel = inv.paymentMethod === 'cash' ? 'نقداً' : inv.paymentMethod === 'card' ? 'بطاقة بنكية' : inv.paymentMethod === 'transfer' ? 'حوالة' : 'آجل';
    const dateStr = new Date(inv.date).toLocaleDateString('ar-MA');

    const itemsRows = inv.items.map((it, i) => {
      const gross = it.quantity * it.unitPrice;
      const taxVal = Math.max(0, gross - it.discount) * (it.taxRate / 100);
      return `<tr>
        <td class="num">${i + 1}</td>
        <td class="prod">${esc(it.productName)}${it.details ? `<div class="det">${esc(it.details)}</div>` : ''}</td>
        <td class="num">${it.quantity}</td>
        <td class="num">${it.unitPrice.toFixed(2)}</td>
        <td class="num">${it.discount.toFixed(2)}</td>
        <td class="num">${taxVal.toFixed(2)}</td>
        <td class="num bold">${it.total.toFixed(2)}</td>
      </tr>`;
    }).join('');

    // أيقونات SVG inline
    const icon = (name: string) => {
      const w = isA5 ? 10 : 12;
      const stroke = tableColor;
      const paths: Record<string, string> = {
        hash: `<path d="M4 9h16M4 15h16M10 3L8 21M16 3l-2 18" stroke="${stroke}" stroke-width="2" stroke-linecap="round" fill="none"/>`,
        calendar: `<rect x="3" y="4" width="18" height="18" rx="2" stroke="${stroke}" stroke-width="2" fill="none"/><path d="M16 2v4M8 2v4M3 10h18" stroke="${stroke}" stroke-width="2" stroke-linecap="round"/>`,
        card: `<rect x="2" y="5" width="20" height="14" rx="2" stroke="${stroke}" stroke-width="2" fill="none"/><path d="M2 10h20" stroke="${stroke}" stroke-width="2"/>`,
        source: `<path d="M3 4h18l-2 16H5L3 4zM3 4l-1-2" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M9 9v7M12 9v7M15 9v7" stroke="${stroke}" stroke-width="1.5"/>`,
        user: `<circle cx="12" cy="8" r="4" stroke="${stroke}" stroke-width="2" fill="none"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8" stroke="${stroke}" stroke-width="2" fill="none"/>`,
      };
      return `<svg width="${w}" height="${w}" viewBox="0 0 24 24">${paths[name] || ''}</svg>`;
    };

    // قوس ربع دائرة في الزاوية العلوية
    const arcSideStyle = arcPos === 'left'
      ? `left:0; top:0; border-radius: 0 0 100% 0;`
      : `right:0; top:0; border-radius: 0 0 0 100%;`;
    const brandSide = arcPos === 'left' ? 'left' : 'right';
    const titleSide = arcPos === 'left' ? 'right' : 'left';

    return `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="utf-8">
<title>فاتورة ${esc(inv.invoiceNumber)}</title>
<style>
  @page { size: ${paperSize}; margin: 0; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; font-family: 'Tahoma','Arial',sans-serif; color: #1f2937; background: #fff; }
  .invoice {
    width: ${pageW};
    min-height: ${pageH};
    position: relative;
    padding: ${isA5?'12mm':'15mm'} ${pageSidePad} ${footH} ${pageSidePad};
    overflow: hidden;
  }
  /* القوس الصغير في الزاوية */
  .arc-deco {
    position: absolute;
    ${arcSideStyle}
    width: ${arcW};
    height: ${arcH};
    background: ${arcColor};
    z-index: 0;
  }
  /* رأس الصفحة */
  .top-row {
    display: flex; justify-content: space-between; align-items: center;
    margin-bottom: ${isA5?'6mm':'9mm'};
    position: relative; z-index: 1;
  }
  .brand-block {
    display: flex; align-items: center; gap: ${isA5?'3mm':'4mm'};
    flex-direction: ${arcPos === 'left' ? 'row' : 'row-reverse'};
  }
  .brand-block .logo-card {
    background: white;
    border-radius: ${isA5?'3mm':'4mm'};
    padding: ${isA5?'1.5mm':'2mm'};
    box-shadow: 0 1mm 3mm rgba(0,0,0,0.12);
    width: ${isA5?'16mm':'20mm'}; height: ${isA5?'16mm':'20mm'};
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0;
  }
  .brand-block .logo-card img { width: 100%; height: 100%; object-fit: contain; }
  .brand-block .brand-text { text-align: ${arcPos === 'left' ? 'right' : 'left'}; }
  .brand-block .brand-text h2 { margin: 0; font-size: ${isA5?'13pt':'17pt'}; font-weight: 900; color: #1f2937; letter-spacing: -0.3pt; }
  .brand-block .brand-text p { margin: 1mm 0 0; font-size: ${isA5?'7pt':'8pt'}; color: #6b7280; }
  .title-text { font-size: ${titleFs}; font-weight: 900; color: ${titleColor}; letter-spacing: -0.8pt; text-align: ${titleSide}; }
  /* شريط ميتا الفاتورة الأفقي المدمج */
  .meta-bar {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: ${isA5?'1.5mm':'2mm'};
    margin-bottom: ${isA5?'2mm':'3mm'};
    padding: ${isA5?'2mm':'2.5mm'} ${isA5?'2.5mm':'3.5mm'};
    background: white;
    border: 1px solid #e5e7eb;
    border-radius: ${isA5?'2mm':'2.5mm'};
    position: relative; z-index: 1;
  }
  .meta-cell { display: flex; align-items: center; gap: ${isA5?'2mm':'2.5mm'}; min-width: 0; }
  .meta-cell .ic { width: ${isA5?'7mm':'9mm'}; height: ${isA5?'7mm':'9mm'}; background: ${tableColor}15; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
  .meta-cell .ic svg { width: ${isA5?'4mm':'5mm'}; height: ${isA5?'4mm':'5mm'}; }
  .meta-cell .txt { min-width: 0; line-height: 1.2; }
  .meta-cell .lbl { color: #9ca3af; font-size: ${isA5?'6.5pt':'7.5pt'}; }
  .meta-cell .val { color: #1f2937; font-size: ${isA5?'8.5pt':'9.5pt'}; font-weight: 800; }
  /* كرت العميل الأفقي المدمج */
  .customer-bar {
    background: white;
    border: 1px solid #e5e7eb;
    border-radius: ${isA5?'2mm':'2.5mm'};
    padding: ${isA5?'2mm 3mm':'2.5mm 4mm'};
    margin-bottom: ${isA5?'3mm':'4mm'};
    display: flex;
    align-items: center;
    gap: ${isA5?'3mm':'4mm'};
    flex-wrap: wrap;
    font-size: ${bodyFs};
    position: relative; z-index: 1;
  }
  .customer-bar .head { display: flex; align-items: center; gap: 1.5mm; color: ${tableColor}; font-weight: 900; font-size: ${isA5?'9pt':'10pt'}; white-space: nowrap; padding-left: ${isA5?'3mm':'4mm'}; border-left: 1px solid #e5e7eb; ${arcPos === 'left' ? 'flex-direction:row-reverse;padding-left:0;padding-right:0;border-left:none;padding-right:${isA5?"3mm":"4mm"};border-right:1px solid #e5e7eb;' : ''} }
  .customer-bar .head svg { width: ${isA5?'4mm':'5mm'}; height: ${isA5?'4mm':'5mm'}; }
  .customer-bar .fields { display: flex; gap: ${isA5?'3mm':'5mm'}; flex-wrap: wrap; flex: 1; }
  .customer-bar .field { color: #6b7280; white-space: nowrap; }
  .customer-bar .field b { color: #1f2937; margin-right: 1mm; font-weight: 700; }
  /* جدول المنتجات — يأخذ مساحة كبيرة */
  table.items { width: 100%; border-collapse: separate; border-spacing: 0; margin-top: ${isA5?'1mm':'2mm'}; font-size: ${bodyFs}; position: relative; z-index: 1; }
  /* تكرار رأس الجدول على كل الصفحات عند الطباعة */
  table.items thead { background: ${tableColor}; color: white; display: table-header-group; }
  table.items tbody { display: table-row-group; }
  table.items thead tr { page-break-inside: avoid; page-break-after: avoid; }
  table.items th { padding: ${isA5?'2.5mm 2mm':'3.5mm 2mm'}; text-align: center; font-weight: 700; font-size: ${isA5?'8.5pt':'9.5pt'}; }
  table.items th:first-child { border-radius: 0 ${isA5?'2mm':'2.5mm'} 0 0; }
  table.items th:last-child { border-radius: ${isA5?'2mm':'2.5mm'} 0 0 0; }
  table.items td { padding: ${isA5?'2.5mm 2mm':'3.5mm 2mm'}; border-bottom: 1px solid #f3f4f6; text-align: center; }
  table.items td.num { font-family: 'Courier New', monospace; color: #4b5563; }
  table.items td.prod { text-align: right; font-weight: 600; color: #1f2937; }
  table.items td.prod .det { color: #9ca3af; font-size: ${isA5?'7pt':'8pt'}; font-weight: normal; margin-top: 0.5mm; }
  table.items td.bold { font-weight: 900; color: ${tableColor}; }
  table.items tbody tr { page-break-inside: avoid; }
  /* ملخص + معلومات الدفع — مدمج */
  .summary-row { display: grid; grid-template-columns: 1fr 1fr; gap: ${isA5?'3mm':'5mm'}; margin-top: ${isA5?'3mm':'4mm'}; page-break-inside: avoid; position: relative; z-index: 1; }
  .totals-card {
    border: 1px solid #e5e7eb;
    border-radius: ${isA5?'2mm':'2.5mm'};
    overflow: hidden;
  }
  .totals-card .line { display: flex; justify-content: space-between; padding: ${isA5?'1.5mm 3mm':'2mm 4mm'}; font-size: ${bodyFs}; color: #4b5563; border-bottom: 1px dashed #e5e7eb; }
  .totals-card .line:last-of-type { border-bottom: none; }
  .totals-card .line b { color: #1f2937; font-weight: 800; }
  .totals-card .grand { background: ${tableColor}; color: white; padding: ${isA5?'2.5mm 3mm':'3mm 4mm'}; display: flex; justify-content: space-between; align-items: center; }
  .totals-card .grand .lbl { font-size: ${isA5?'11pt':'13pt'}; font-weight: 800; }
  .totals-card .grand .val { font-size: ${isA5?'13pt':'16pt'}; font-weight: 900; }
  .payment-card {
    background: white;
    border: 1px solid #e5e7eb;
    border-radius: ${isA5?'2mm':'2.5mm'};
    padding: ${isA5?'2.5mm 3mm':'3mm 4mm'};
  }
  .payment-card .head { display: flex; align-items: center; gap: 1.5mm; color: ${tableColor}; font-weight: 900; font-size: ${isA5?'9pt':'10pt'}; margin-bottom: 1.5mm; ${arcPos === 'left' ? 'flex-direction:row-reverse;' : ''} }
  .payment-card .head svg { width: ${isA5?'4mm':'5mm'}; height: ${isA5?'4mm':'5mm'}; }
  .payment-card .field { font-size: ${bodyFs}; color: #4b5563; padding: 0.5mm 0; }
  .payment-card .field b { color: #1f2937; }
  /* الشروط والأحكام */
  .terms-section {
    margin-top: ${isA5?'4mm':'6mm'};
    border-top: 1px solid #e5e7eb;
    padding-top: ${isA5?'3mm':'4mm'};
    display: grid;
    grid-template-columns: auto 4px 1fr;
    gap: ${isA5?'3mm':'4mm'};
    align-items: center;
    page-break-inside: avoid;
    position: relative; z-index: 1;
  }
  .terms-section .label { font-weight: 900; color: ${arcColor}; font-size: ${isA5?'9pt':'10pt'}; white-space: nowrap; }
  .terms-section .sep { width: 3px; background: ${arcColor}; height: 100%; min-height: ${isA5?'6mm':'8mm'}; border-radius: 2px; }
  .terms-section .body { color: #6b7280; font-size: ${bodyFs}; line-height: 1.5; text-align: right; }
  /* الذيل الرفيع */
  .footer {
    position: absolute; left: 0; right: 0; bottom: 0;
    height: ${footH};
    border-top: 1px solid #e5e7eb;
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    align-items: center;
    padding: 0 ${pageSidePad};
    font-size: ${isA5?'7pt':'8pt'};
    color: #6b7280;
  }
  .footer .col { display: flex; align-items: center; gap: 2.5mm; }
  .footer .col.center { justify-content: center; }
  .footer .col.right { justify-content: flex-start; flex-direction: row-reverse; }
  .footer .qr-tiny { width: ${isA5?'10mm':'12mm'}; height: ${isA5?'10mm':'12mm'}; flex-shrink: 0; }
  .footer .qr-tiny img { width: 100%; height: 100%; }
  .footer .brand-mini { display: flex; align-items: center; gap: 2mm; ${arcPos === 'left' ? 'flex-direction:row-reverse;' : ''} }
  .footer .brand-mini .ic { width: ${isA5?'7mm':'9mm'}; height: ${isA5?'7mm':'9mm'}; color: ${tableColor}; }
  .footer .brand-mini .txt { color: #6b7280; font-size: ${isA5?'7pt':'8pt'}; font-weight: 700; }
  .footer .brand-mini .txt b { display: block; color: #1f2937; font-size: ${isA5?'8pt':'9pt'}; }
  .footer .thanks { text-align: center; }
  .footer .thanks .heart { color: ${arcColor}; font-size: ${isA5?'10pt':'12pt'}; }
  .footer .thanks .t1 { color: ${footerColor}; font-weight: 700; }
  .footer .thanks .t2 { color: #9ca3af; font-size: ${isA5?'7pt':'7.5pt'}; margin-top: 0.5mm; }
  .footer .verify-txt { color: #9ca3af; font-size: ${isA5?'7pt':'7.5pt'}; line-height: 1.3; }
</style></head>
<body>
  <div class="invoice">
    <div class="arc-deco"></div>

    <!-- رأس الصفحة -->
    <div class="top-row">
      <div class="brand-block">
        <div class="logo-card">${storeLogo ? `<img src="${storeLogo}" alt="logo"/>` : logoSvg}</div>
        <div class="brand-text">
          <h2>${esc(settings.storeName || 'متجري')}</h2>
          ${settings.storeSubtitle ? `<p>${esc(settings.storeSubtitle)}</p>` : ''}
        </div>
      </div>
      <div class="title-text">فاتورة مبيعات</div>
    </div>

    <!-- شريط ميتا الفاتورة الأفقي -->
    <div class="meta-bar">
      <div class="meta-cell"><div class="ic">${icon('hash')}</div><div class="txt"><div class="lbl">رقم الفاتورة</div><div class="val">${esc(inv.invoiceNumber)}</div></div></div>
      <div class="meta-cell"><div class="ic">${icon('calendar')}</div><div class="txt"><div class="lbl">التاريخ</div><div class="val">${dateStr}</div></div></div>
      <div class="meta-cell"><div class="ic">${icon('card')}</div><div class="txt"><div class="lbl">طريقة الدفع</div><div class="val">${payLabel}</div></div></div>
      <div class="meta-cell"><div class="ic">${icon('source')}</div><div class="txt"><div class="lbl">المصدر</div><div class="val">${inv.sourceType === 'sale' ? 'مبيعات' : inv.sourceType === 'supplierInvoice' ? 'شراء' : inv.sourceType === 'debt' ? 'دين' : 'يدوي'}</div></div></div>
    </div>

    <!-- كرت العميل الأفقي -->
    <div class="customer-bar">
      <div class="head">${icon('user')} <span>بيانات العميل</span></div>
      <div class="fields">
        ${inv.customer.name ? `<span class="field">الاسم: <b>${esc(inv.customer.name)}</b></span>` : ''}
        ${inv.customer.phone ? `<span class="field">الجوال: <b dir="ltr">${esc(inv.customer.phone)}</b></span>` : ''}
        ${inv.customer.address ? `<span class="field">العنوان: <b>${esc(inv.customer.address)}</b></span>` : ''}
        ${inv.customer.email ? `<span class="field">البريد: <b dir="ltr">${esc(inv.customer.email)}</b></span>` : ''}
        ${inv.customer.taxId ? `<span class="field">ر.ضريبي: <b>${esc(inv.customer.taxId)}</b></span>` : ''}
      </div>
    </div>

    <!-- جدول المنتجات -->
    <table class="items">
      <thead>
        <tr>
          <th style="width:6%">#</th>
          <th style="width:36%">الصنف</th>
          <th style="width:8%">الكمية</th>
          <th style="width:12%">سعر الوحدة</th>
          <th style="width:11%">الخصم</th>
          <th style="width:13%">ضريبة القيمة</th>
          <th style="width:14%">الإجمالي</th>
        </tr>
      </thead>
      <tbody>${itemsRows}</tbody>
    </table>

    <!-- ملخص + معلومات الدفع -->
    <div class="summary-row">
      <div class="payment-card">
        <div class="head">${icon('card')} <span>معلومات الدفع</span></div>
        <div class="field">طريقة الدفع: <b>${payLabel}</b></div>
        ${inv.notes ? `<div class="field" style="margin-top:2mm"><b style="color:${tableColor}">ملاحظة:</b><br>${esc(inv.notes).replace(/\n/g,'<br>')}</div>` : ''}
      </div>
      <div class="totals-card">
        <div class="line"><span>المجموع الفرعي:</span><b>${inv.subtotal.toFixed(2)} ${esc(cur)}</b></div>
        ${inv.totalTax > 0 ? `<div class="line"><span>إجمالي الضريبة:</span><b>${inv.totalTax.toFixed(2)} ${esc(cur)}</b></div>` : `<div class="line"><span>إجمالي الضريبة:</span><b>0.00 ${esc(cur)}</b></div>`}
        ${inv.totalDiscount > 0 ? `<div class="line"><span>إجمالي الخصم:</span><b style="color:#dc2626">-${inv.totalDiscount.toFixed(2)} ${esc(cur)}</b></div>` : `<div class="line"><span>إجمالي الخصم:</span><b>0.00 ${esc(cur)}</b></div>`}
        <div class="grand"><span class="lbl">الإجمالي:</span><span class="val">${inv.total.toFixed(2)} ${esc(cur)}</span></div>
      </div>
    </div>

    ${inv.terms ? `<div class="terms-section">
      <div class="label">📋 الشروط والأحكام</div>
      <div class="sep"></div>
      <div class="body">${esc(inv.terms).replace(/\n/g, '<br>')}</div>
    </div>` : ''}

    <!-- الذيل الرفيع -->
    <div class="footer">
      <div class="col">
        <div class="qr-tiny">${qrDataUrl ? `<img src="${qrDataUrl}" alt="QR"/>` : ''}</div>
        <div class="verify-txt">امسح الرمز للتحقق<br>من صحة الفاتورة</div>
      </div>
      <div class="col center">
        <div class="thanks">
          <div><span class="heart">♥</span> <span class="t1">شكراً لتعاملكم معنا</span></div>
          <div class="t2">نتطلع لخدمتكم دائماً</div>
        </div>
      </div>
      <div class="col right">
        <div class="brand-mini">
          <div class="ic"><svg viewBox="0 0 24 24" width="100%" height="100%"><path d="M3 3h2l2 12h12l2-8H7" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="10" cy="20" r="1.5" fill="currentColor"/><circle cx="17" cy="20" r="1.5" fill="currentColor"/></svg></div>
          <div class="txt"><b>${esc(settings.storeName || 'متجري')}</b>${settings.storeSubtitle ? esc(settings.storeSubtitle) : ''}</div>
        </div>
      </div>
    </div>
  </div>
  <script>setTimeout(()=>{try{window.print()}catch(e){}},400)</script>
</body></html>`;
  };

  // ─── Print ─────────────────────────────────────────────────
  const captureQR = (id: string): string => {
    try {
      const svgEl = document.querySelector(`#${id}`) as SVGElement | null;
      if (!svgEl) return '';
      const serialized = new XMLSerializer().serializeToString(svgEl);
      return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(serialized)))}`;
    } catch { return ''; }
  };

  const printInvoice = async (inv: CustomInvoice, paperOverride?: 'A4' | 'A5') => {
    setPreviewInvoice(inv);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const qr = captureQR('preview-qr-svg');
    const html = generateInvoiceHTML(inv, qr, paperOverride || previewPaper);
    await printOrShare(html, inv.invoiceNumber || inv.id, undefined);
  };

  // ─── Filters ───────────────────────────────────────────────
  const filteredInvoices = useMemo(() => {
    let list = customInvoices.slice().sort((a, b) => b.createdAt - a.createdAt);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(i =>
        i.invoiceNumber.toLowerCase().includes(q) ||
        i.customer.name.toLowerCase().includes(q) ||
        i.items.some(it => it.productName.toLowerCase().includes(q))
      );
    }
    return list;
  }, [customInvoices, search]);

  const filteredCustomers = useMemo(() => {
    if (!search.trim()) return customers;
    const q = search.toLowerCase();
    return customers.filter(c => c.name.toLowerCase().includes(q) || c.phone?.includes(search));
  }, [customers, search]);

  const fmtDate = (ts: number) => new Date(ts).toLocaleDateString(isRTL ? 'ar-MA' : 'fr-FR');

  // ─── RENDER ─────────────────────────────────────────────────
  return (
    <div className="space-y-4 font-cairo" dir={isRTL ? 'rtl' : 'ltr'}>
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-black text-gray-800 dark:text-white flex items-center gap-2">
            <FileText size={22} className="text-primary"/>{t.invoice_editor || 'محرر الفواتير'}
          </h1>
          <p className="text-xs text-gray-500">{customInvoices.length} {t.invoice || 'فاتورة'} • {t.records || 'سجل كامل'}</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-100 dark:bg-gray-800 p-1 rounded-2xl">
        <button onClick={() => { setView('new'); setForm(initialForm()); setEditingId(null); }}
          className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold transition-all ${
            view === 'new' ? 'bg-white dark:bg-gray-700 text-primary shadow' : 'text-gray-500'
          }`}>
          <FilePlus size={14}/> {editingId ? (t.editing || 'تعديل') : (t.new || 'جديدة')}
        </button>
        <button onClick={() => setView('list')}
          className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold transition-all ${
            view === 'list' ? 'bg-white dark:bg-gray-700 text-primary shadow' : 'text-gray-500'
          }`}>
          <Database size={14}/> {t.records || 'السجل'} ({customInvoices.length})
        </button>
      </div>

      {/* ═══════════ VIEW: NEW/EDIT ═══════════ */}
      {view === 'new' && (
        <div className="space-y-3">
          {/* استيراد من سجل */}
          <div className="bg-blue-50 dark:bg-blue-900/20 rounded-2xl p-3 flex flex-wrap gap-2 items-center">
            <span className="text-xs font-bold text-blue-700 dark:text-blue-300 flex items-center gap-1"><Database size={14}/>{t.import_from || 'استيراد من'}:</span>
            <button onClick={() => setSourcePicker('sale')} className="text-xs bg-white dark:bg-gray-800 px-3 py-1.5 rounded-lg font-bold hover:bg-blue-100 dark:hover:bg-gray-700">📋 {t.sale || 'مبيعة'}</button>
            <button onClick={() => setSourcePicker('supplierInvoice')} className="text-xs bg-white dark:bg-gray-800 px-3 py-1.5 rounded-lg font-bold hover:bg-blue-100 dark:hover:bg-gray-700">🧾 {t.purchase_invoice || 'فاتورة شراء'}</button>
            <button onClick={() => setSourcePicker('debt')} className="text-xs bg-white dark:bg-gray-800 px-3 py-1.5 rounded-lg font-bold hover:bg-blue-100 dark:hover:bg-gray-700">💳 {t.debt || 'دين'}</button>
            <span className="text-gray-300 dark:text-gray-600">|</span>
            <button onClick={() => setScannerOpen(true)} className="text-xs bg-primary text-white px-3 py-1.5 rounded-lg font-bold hover:bg-primary/90 flex items-center gap-1">
              <Camera size={12}/> {t.scan_invoice_qr || 'مسح QR فاتورة'}
            </button>
            <span className="text-[10px] text-gray-500 hidden sm:inline">💡 {t.hid_scan_hint || 'أو امسح بجهاز HID مباشرة'}</span>
          </div>

          {/* بيانات الفاتورة */}
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-4 border border-gray-100 dark:border-gray-700">
            <h3 className="text-sm font-black text-primary mb-3 flex items-center gap-1"><FileText size={14}/>{t.invoice_data || 'بيانات الفاتورة'}</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.invoice_number || 'رقم الفاتورة'}</label>
                <input type="text" value={form.invoiceNumber} onChange={e => setForm(p => ({ ...p, invoiceNumber: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
              </div>
              <div>
                <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.date || 'التاريخ'}</label>
                <input type="date" value={new Date(form.date).toISOString().slice(0, 10)}
                  onChange={e => setForm(p => ({ ...p, date: new Date(e.target.value).getTime() }))}
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
              </div>
              <div>
                <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.payment_method || 'طريقة الدفع'}</label>
                <select value={form.paymentMethod} onChange={e => setForm(p => ({ ...p, paymentMethod: e.target.value as PaymentMethod }))}
                  className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white">
                  <option value="cash">{t.cash || 'نقداً'}</option>
                  <option value="card">{t.card || 'بطاقة'}</option>
                  <option value="transfer">{t.transfer || 'حوالة بنكية'}</option>
                  <option value="debt">{t.debt || 'آجل (دين)'}</option>
                </select>
              </div>
            </div>
          </div>

          {/* بيانات العميل */}
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-4 border border-gray-100 dark:border-gray-700">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-black text-primary flex items-center gap-1"><UserIcon size={14}/>{t.customer_data || 'بيانات العميل'}</h3>
              <button onClick={() => setCustomerPicker(true)} className="text-xs bg-primary text-white px-3 py-1.5 rounded-lg font-bold hover:bg-primary/90 flex items-center gap-1">
                <Search size={12}/> {t.pick_from_records || 'اختر من السجل'}
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input type="text" value={form.customer.name} onChange={e => setForm(p => ({ ...p, customer: { ...p.customer, name: e.target.value } }))}
                placeholder={(t.customer_name || 'الاسم') + ' *'}
                className="px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
              <input type="tel" value={form.customer.phone || ''} onChange={e => setForm(p => ({ ...p, customer: { ...p.customer, phone: e.target.value } }))}
                placeholder={t.phone || 'الجوال'} dir="ltr"
                className="px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
              <input type="email" value={form.customer.email || ''} onChange={e => setForm(p => ({ ...p, customer: { ...p.customer, email: e.target.value } }))}
                placeholder={t.email || 'البريد الإلكتروني'} dir="ltr"
                className="px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
              <input type="text" value={form.customer.address || ''} onChange={e => setForm(p => ({ ...p, customer: { ...p.customer, address: e.target.value } }))}
                placeholder={t.address || 'العنوان'}
                className="px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
              <input type="text" value={form.customer.taxId || ''} onChange={e => setForm(p => ({ ...p, customer: { ...p.customer, taxId: e.target.value } }))}
                placeholder={t.tax_id || 'الرقم الضريبي'}
                className="md:col-span-2 px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
            </div>
          </div>

          {/* المنتجات */}
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-4 border border-gray-100 dark:border-gray-700">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-black text-primary flex items-center gap-1"><Package size={14}/>{t.items || 'الأصناف'} *</h3>
              <button onClick={addItem} className="text-xs text-primary font-bold flex items-center gap-1"><Plus size={12}/>{t.add_item || 'إضافة بند'}</button>
            </div>
            <div className="space-y-2">
              {form.items.map((it, i) => (
                <div key={i} className="bg-gray-50 dark:bg-gray-900/30 p-2 rounded-xl">
                  <div className="grid grid-cols-12 gap-1 items-center mb-1">
                    <div className="col-span-4 flex gap-1">
                      <input type="text" value={it.productName} onChange={e => updateItem(i, { productName: e.target.value })}
                        placeholder={t.product_name || 'اسم المنتج'}
                        className="flex-1 px-2 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-xs dark:text-white"/>
                      <button onClick={() => setProductPicker(i)} title={t.pick_product || 'اختر من المخزون'}
                        className="px-2 bg-primary/10 text-primary rounded-lg hover:bg-primary hover:text-white"><Search size={12}/></button>
                    </div>
                    <input type="text" value={it.details || ''} onChange={e => updateItem(i, { details: e.target.value })}
                      placeholder={t.details || 'تفاصيل'}
                      className="col-span-3 px-2 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-xs dark:text-white"/>
                    <input type="number" value={it.quantity || ''} onChange={e => updateItem(i, { quantity: parseFloat(e.target.value) || 0 })}
                      onFocus={e => e.target.select()} placeholder={t.qty || 'كمية'}
                      className="col-span-1 px-1 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-xs text-center dark:text-white"/>
                    <input type="number" step="0.01" value={it.unitPrice || ''} onChange={e => updateItem(i, { unitPrice: parseFloat(e.target.value) || 0 })}
                      onFocus={e => e.target.select()} placeholder={t.price || 'سعر'}
                      className="col-span-2 px-1 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-xs text-center dark:text-white"/>
                    <input type="number" step="0.01" value={it.discount || ''} onChange={e => updateItem(i, { discount: parseFloat(e.target.value) || 0 })}
                      onFocus={e => e.target.select()} placeholder={t.discount_short || 'خصم'}
                      className="col-span-1 px-1 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-xs text-center dark:text-white"/>
                    <input type="number" step="0.01" value={it.taxRate || ''} onChange={e => updateItem(i, { taxRate: parseFloat(e.target.value) || 0 })}
                      onFocus={e => e.target.select()} placeholder="%ض"
                      className="col-span-1 px-1 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-xs text-center dark:text-white"/>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <button onClick={() => removeItem(i)} className="text-red-500 p-1 hover:bg-red-50 dark:hover:bg-red-900/20 rounded">
                      <X size={12}/>
                    </button>
                    <div className="font-bold text-primary">
                      {t.line_total || 'إجمالي البند'}: {it.total.toFixed(2)} {cur}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* الملخص */}
            <div className="mt-3 bg-primary/5 rounded-xl p-3 space-y-1 text-xs">
              <div className="flex justify-between"><span className="text-gray-500">{t.subtotal || 'المجموع الفرعي'}:</span><span className="font-bold dark:text-white">{totals.subtotal.toFixed(2)} {cur}</span></div>
              {totals.totalDiscount > 0 && <div className="flex justify-between"><span className="text-gray-500">{t.total_discount || 'إجمالي الخصم'}:</span><span className="font-bold text-red-500">-{totals.totalDiscount.toFixed(2)} {cur}</span></div>}
              {totals.totalTax > 0 && <div className="flex justify-between"><span className="text-gray-500">{t.total_tax || 'إجمالي الضريبة'}:</span><span className="font-bold dark:text-white">{totals.totalTax.toFixed(2)} {cur}</span></div>}
              <div className="border-t border-gray-200 dark:border-gray-600 pt-1 flex justify-between text-base">
                <span className="font-bold dark:text-white">{t.total || 'الإجمالي'}:</span>
                <span className="font-black text-primary">{totals.total.toFixed(2)} {cur}</span>
              </div>
            </div>
          </div>

          {/* ملاحظات + شروط */}
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-4 border border-gray-100 dark:border-gray-700 grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.notes || 'ملاحظات'}</label>
              <textarea value={form.notes || ''} onChange={e => setForm(p => ({ ...p, notes: e.target.value }))} rows={3}
                className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
            </div>
            <div>
              <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.terms || 'الشروط والأحكام'}</label>
              <textarea value={form.terms || ''} onChange={e => setForm(p => ({ ...p, terms: e.target.value }))} rows={3}
                className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
            </div>
          </div>

          {/* أزرار */}
          <div className="flex gap-2 sticky bottom-0 bg-gray-50 dark:bg-gray-900 pt-2 -mx-1 px-1">
            <button onClick={saveInvoice} className="flex-1 py-3 rounded-xl bg-primary text-white text-sm font-bold flex items-center justify-center gap-2 shadow hover:bg-primary/90">
              <Save size={16}/> {editingId ? (t.update_invoice || 'تحديث') : (t.save_to_records || 'حفظ في السجل')}
            </button>
            <button onClick={() => {
              const tempInv: CustomInvoice = {
                ...form, ...totals,
                id: editingId || 'PREVIEW',
                createdBy: currentUser.id,
                createdAt: Date.now(),
              };
              setPreviewInvoice(tempInv);
            }} className="px-4 py-3 rounded-xl bg-blue-500 text-white text-sm font-bold flex items-center gap-2 hover:bg-blue-600">
              <Eye size={16}/> {t.preview || 'معاينة'}
            </button>
          </div>
        </div>
      )}

      {/* ═══════════ VIEW: LIST ═══════════ */}
      {view === 'list' && (
        <>
          <div className="relative">
            <Search size={15} className="absolute top-3 start-3 text-gray-400"/>
            <input type="text" value={search} onChange={e => setSearch(e.target.value)}
              placeholder={t.search_invoice || 'بحث برقم الفاتورة أو اسم العميل...'}
              className="w-full ps-9 pe-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm dark:text-white"/>
          </div>
          <div className="space-y-2">
            {filteredInvoices.length === 0 ? (
              <div className="text-center py-16 text-gray-400">
                <FileText size={48} className="mx-auto mb-3 opacity-30"/>
                <p className="font-bold">{t.no_custom_invoices || 'لا توجد فواتير محرّرة بعد'}</p>
                <button onClick={() => { setView('new'); setForm(initialForm()); setEditingId(null); }} className="mt-3 text-xs bg-primary text-white px-4 py-2 rounded-xl font-bold">
                  {t.create_first || '+ إنشاء أول فاتورة'}
                </button>
              </div>
            ) : filteredInvoices.map(inv => (
              <div key={inv.id} className="bg-white dark:bg-gray-800 rounded-2xl p-3 border border-gray-100 dark:border-gray-700 hover:border-primary transition-colors">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-sm text-gray-800 dark:text-white truncate">{inv.invoiceNumber} — {inv.customer.name}</p>
                    <p className="text-xs text-gray-500 flex items-center gap-2 flex-wrap">
                      <span><Calendar size={10} className="inline"/> {fmtDate(inv.date)}</span>
                      <span>{inv.items.length} {t.items || 'صنف'}</span>
                      {inv.sourceType && inv.sourceType !== 'manual' && <span className="text-blue-500">⤴ {inv.sourceType === 'sale' ? 'مبيعة' : inv.sourceType === 'supplierInvoice' ? 'شراء' : 'دين'}</span>}
                    </p>
                  </div>
                  <div className="text-end flex-shrink-0">
                    <p className="font-black text-primary text-sm">{inv.total.toFixed(2)} <span className="text-[9px] opacity-60">{cur}</span></p>
                  </div>
                </div>
                <div className="flex gap-1 flex-wrap">
                  <button onClick={() => setPreviewInvoice(inv)} className="flex-1 flex items-center justify-center gap-1 bg-blue-500/10 text-blue-500 py-1.5 rounded-lg text-xs font-bold hover:bg-blue-500 hover:text-white">
                    <Eye size={12}/> {t.preview || 'معاينة'}
                  </button>
                  <button onClick={() => editInvoice(inv)} className="flex-1 flex items-center justify-center gap-1 bg-primary/10 text-primary py-1.5 rounded-lg text-xs font-bold hover:bg-primary hover:text-white">
                    <Edit2 size={12}/> {t.edit || 'تعديل'}
                  </button>
                  <button onClick={() => duplicateInvoice(inv)} className="flex-1 flex items-center justify-center gap-1 bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 py-1.5 rounded-lg text-xs font-bold hover:bg-gray-200">
                    <Copy size={12}/> {t.duplicate || 'نسخ'}
                  </button>
                  <button onClick={() => printInvoice(inv)} className="flex-1 flex items-center justify-center gap-1 bg-green-500/10 text-green-500 py-1.5 rounded-lg text-xs font-bold hover:bg-green-500 hover:text-white">
                    <Printer size={12}/> {t.print || 'طباعة'}
                  </button>
                  {isAdmin && (
                    <button onClick={() => deleteInvoice(inv.id)} className="flex items-center justify-center gap-1 bg-red-500/10 text-red-500 px-2 py-1.5 rounded-lg text-xs font-bold hover:bg-red-500 hover:text-white">
                      <Trash2 size={12}/>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* ═══════════ Customer Picker ═══════════ */}
      {customerPicker && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-3">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md shadow-2xl flex flex-col" style={{ maxHeight: 'calc(100vh - 60px)' }}>
            <div className="flex items-center justify-between p-3 border-b border-gray-100 dark:border-gray-700">
              <h3 className="font-black dark:text-white text-sm">{t.pick_customer || 'اختر زبوناً'}</h3>
              <button onClick={() => setCustomerPicker(false)} className="text-gray-400"><X size={18}/></button>
            </div>
            <div className="p-3">
              <input type="text" value={search} onChange={e => setSearch(e.target.value)} autoFocus
                placeholder={t.search || 'بحث...'}
                className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
            </div>
            <div className="overflow-y-auto p-3 pt-0 space-y-1">
              {filteredCustomers.length === 0 ? (
                <p className="text-center text-gray-400 text-xs py-8">{t.no_customers || 'لا يوجد زبائن'}</p>
              ) : filteredCustomers.map(c => (
                <button key={c.id} onClick={() => pickCustomer(c)}
                  className="w-full text-start p-3 rounded-xl bg-gray-50 dark:bg-gray-900/30 hover:bg-primary hover:text-white group">
                  <p className="font-bold text-sm dark:text-white group-hover:text-white">{c.name}</p>
                  {c.phone && <p className="text-xs text-gray-500 group-hover:text-white/80" dir="ltr">{c.phone}</p>}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════ Product Picker ═══════════ */}
      {productPicker !== null && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-3">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md shadow-2xl flex flex-col" style={{ maxHeight: 'calc(100vh - 60px)' }}>
            <div className="flex items-center justify-between p-3 border-b border-gray-100 dark:border-gray-700">
              <h3 className="font-black dark:text-white text-sm">{t.pick_product || 'اختر منتجاً من المخزون'}</h3>
              <button onClick={() => setProductPicker(null)} className="text-gray-400"><X size={18}/></button>
            </div>
            <div className="p-3">
              <input type="text" value={search} onChange={e => setSearch(e.target.value)} autoFocus
                placeholder={t.search || 'بحث...'}
                className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
            </div>
            <div className="overflow-y-auto p-3 pt-0 space-y-1">
              {products.filter(p => !search.trim() || p.name.toLowerCase().includes(search.toLowerCase()) || p.barcode?.includes(search)).slice(0, 50).map(p => (
                <button key={p.id} onClick={() => pickProduct(productPicker, p)}
                  className="w-full text-start p-3 rounded-xl bg-gray-50 dark:bg-gray-900/30 hover:bg-primary hover:text-white group flex justify-between items-center">
                  <span>
                    <p className="font-bold text-sm dark:text-white group-hover:text-white">{p.name}</p>
                    {p.barcode && <p className="text-xs text-gray-500 group-hover:text-white/80" dir="ltr">{p.barcode}</p>}
                  </span>
                  <span className="font-black text-primary group-hover:text-white text-sm">{p.price.toFixed(2)} {cur}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════ Source Picker ═══════════ */}
      {sourcePicker && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-3">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md shadow-2xl flex flex-col" style={{ maxHeight: 'calc(100vh - 60px)' }}>
            <div className="flex items-center justify-between p-3 border-b border-gray-100 dark:border-gray-700">
              <h3 className="font-black dark:text-white text-sm">
                {t.import_from || 'استيراد من'} {sourcePicker === 'sale' ? (t.sales_records || 'سجل المبيعات') : sourcePicker === 'supplierInvoice' ? (t.purchase_invoices || 'فواتير الشراء') : (t.debt_records || 'سجل الديون')}
              </h3>
              <button onClick={() => setSourcePicker(null)} className="text-gray-400"><X size={18}/></button>
            </div>
            <div className="overflow-y-auto p-3 space-y-2">
              {sourcePicker === 'sale' && sales.slice(0, 30).map(s => (
                <button key={s.id} onClick={() => importFromSale(s)} className="w-full text-start p-3 rounded-xl bg-gray-50 dark:bg-gray-900/30 hover:bg-primary hover:text-white group">
                  <p className="font-bold text-sm dark:text-white group-hover:text-white">{s.id}</p>
                  <p className="text-xs text-gray-500 group-hover:text-white/80">{s.customerName || (t.walk_in || 'زبون عابر')} • {s.total.toFixed(2)} {cur} • {fmtDate(s.timestamp)}</p>
                </button>
              ))}
              {sourcePicker === 'supplierInvoice' && supplierInvoices.map(si => (
                <button key={si.id} onClick={() => importFromSupplierInvoice(si)} className="w-full text-start p-3 rounded-xl bg-gray-50 dark:bg-gray-900/30 hover:bg-primary hover:text-white group">
                  <p className="font-bold text-sm dark:text-white group-hover:text-white">{si.invoiceNumber || si.id}</p>
                  <p className="text-xs text-gray-500 group-hover:text-white/80">{si.supplierName} • {si.total.toFixed(2)} {cur} • {fmtDate(si.date)}</p>
                </button>
              ))}
              {sourcePicker === 'debt' && debts.filter(d => d.status !== 'paid').map(d => (
                <button key={d.id} onClick={() => importFromDebt(d)} className="w-full text-start p-3 rounded-xl bg-gray-50 dark:bg-gray-900/30 hover:bg-primary hover:text-white group">
                  <p className="font-bold text-sm dark:text-white group-hover:text-white">{d.customerName}</p>
                  <p className="text-xs text-gray-500 group-hover:text-white/80">{t.remaining || 'المتبقي'}: {d.remainingAmount.toFixed(2)} {cur}</p>
                </button>
              ))}
              {((sourcePicker === 'sale' && !sales.length) || (sourcePicker === 'supplierInvoice' && !supplierInvoices.length) || (sourcePicker === 'debt' && !debts.filter(d => d.status !== 'paid').length)) && (
                <p className="text-center text-gray-400 text-xs py-8 flex items-center justify-center gap-2"><AlertCircle size={14}/>{t.no_records || 'لا توجد سجلات'}</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════ Preview Modal ═══════════ */}
      {previewInvoice && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-2 overflow-auto">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-5xl shadow-2xl flex flex-col" style={{ maxHeight: 'calc(100vh - 30px)' }}>
            <div className="flex items-center justify-between p-3 border-b border-gray-100 dark:border-gray-700 flex-wrap gap-2">
              <div>
                <h3 className="font-black dark:text-white text-sm flex items-center gap-1"><Eye size={14}/>{t.preview || 'معاينة'}: {previewInvoice.invoiceNumber}</h3>
                <p className="text-[10px] text-gray-500 mt-0.5">📄 {paperDims} • <b className={pageCount > 1 ? 'text-orange-500' : 'text-green-500'}>{pageCount}</b> {pageCount === 1 ? (t.page || 'صفحة') : (t.pages || 'صفحات')} {pageCount > 1 ? `(${previewInvoice.items.length} ${t.items || 'بند'})` : ''}</p>
              </div>
              <div className="flex gap-1 items-center flex-wrap">
                {/* اختيار حجم الورقة */}
                <div className="flex gap-0 bg-gray-100 dark:bg-gray-700 rounded-lg overflow-hidden text-xs font-bold">
                  <button onClick={() => setPreviewPaper('A4')} className={`px-3 py-1.5 ${previewPaper === 'A4' ? 'bg-primary text-white' : 'text-gray-600 dark:text-gray-300'}`}>A4</button>
                  <button onClick={() => setPreviewPaper('A5')} className={`px-3 py-1.5 ${previewPaper === 'A5' ? 'bg-primary text-white' : 'text-gray-600 dark:text-gray-300'}`}>A5</button>
                </div>
                {/* تكبير/تصغير */}
                <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-700 rounded-lg px-2 py-1 text-xs">
                  <button onClick={() => setZoom(z => Math.max(0.3, z - 0.1))} className="px-2 font-black text-gray-700 dark:text-gray-200 hover:text-primary">−</button>
                  <span className="font-bold text-gray-700 dark:text-gray-200 w-10 text-center">{Math.round(zoom * 100)}%</span>
                  <button onClick={() => setZoom(z => Math.min(1.5, z + 0.1))} className="px-2 font-black text-gray-700 dark:text-gray-200 hover:text-primary">+</button>
                  <button onClick={() => setZoom(0.65)} className="px-1.5 text-[10px] text-gray-500 hover:text-primary">{t.fit || 'ملاءمة'}</button>
                </div>
                <button onClick={() => printInvoice(previewInvoice, previewPaper)} className="text-xs bg-primary text-white px-3 py-1.5 rounded-lg font-bold flex items-center gap-1">
                  <Printer size={12}/> {t.print || 'طباعة'}
                </button>
                <button onClick={() => setPreviewInvoice(null)} className="text-gray-400 px-2"><X size={18}/></button>
              </div>
            </div>
            <div ref={previewRef} className="overflow-auto p-4 bg-gray-200 dark:bg-gray-900" style={{ minHeight: '60vh' }}>
              {(() => {
                const c = settings.invoiceColors || {};
                const arcColor = c.arc || c.accent || '#f59e0b';
                const titleColor = c.title || c.header || c.primary || '#0284c7';
                const tableColor = c.table || c.header || c.primary || '#0284c7';
                const footerColor = c.footer || c.primary || '#0284c7';
                const arcPos = settings.invoiceArcPosition || 'left';
                const isA5 = previewPaper === 'A5';
                const pageW = isA5 ? '148mm' : '210mm';
                const pageH = isA5 ? '210mm' : '297mm';
                const arcW = isA5 ? '30mm' : '40mm';
                const arcH = isA5 ? '26mm' : '34mm';
                const footH = isA5 ? '14mm' : '17mm';
                const pageSidePad = isA5 ? '10mm' : '14mm';
                const titleFs = isA5 ? '20pt' : '28pt';
                const bodyFs = isA5 ? '8pt' : '9pt';
                const payLabel = previewInvoice.paymentMethod === 'cash' ? 'نقداً' : previewInvoice.paymentMethod === 'card' ? 'بطاقة' : previewInvoice.paymentMethod === 'transfer' ? 'حوالة' : 'آجل';
                const arcSideStyle: React.CSSProperties = arcPos === 'left'
                  ? { left: 0, top: 0, borderRadius: '0 0 100% 0' }
                  : { right: 0, top: 0, borderRadius: '0 0 0 100%' };
                return (
                  <div style={{ transform: `scale(${zoom})`, transformOrigin: 'top center', transition: 'transform 0.2s', width: pageW, margin: '0 auto', paddingBottom: `${Math.max(0, (1 - zoom) * 200)}mm` }}>
                    <div ref={pageContentRef} className="shadow-2xl" style={{
                      background: 'white', width: pageW, minHeight: pageH, position: 'relative',
                      padding: `${isA5?'12mm':'15mm'} ${pageSidePad} ${footH} ${pageSidePad}`,
                      fontFamily: 'Tahoma', overflow: 'hidden', color: '#1f2937'
                    }}>
                      {/* القوس الصغير */}
                      <div style={{ position: 'absolute', ...arcSideStyle, width: arcW, height: arcH, background: arcColor, zIndex: 0 }}/>

                      {/* رأس الصفحة */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: isA5?'6mm':'9mm', position: 'relative', zIndex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: isA5?'3mm':'4mm', flexDirection: arcPos === 'left' ? 'row' : 'row-reverse' }}>
                          <div style={{ background: 'white', borderRadius: isA5?'3mm':'4mm', padding: isA5?'1.5mm':'2mm', boxShadow: '0 1mm 3mm rgba(0,0,0,0.12)', width: isA5?'16mm':'20mm', height: isA5?'16mm':'20mm', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            {(settings as any).storeLogo
                              ? <img src={(settings as any).storeLogo} style={{ width: '100%', height: '100%', objectFit: 'contain' }}/>
                              : <div style={{ width: '100%', height: '100%', background: tableColor, borderRadius: '2mm', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontSize: isA5?'8pt':'10pt', fontWeight: 900 }}>LOGO</div>}
                          </div>
                          <div style={{ textAlign: arcPos === 'left' ? 'right' : 'left' }}>
                            <h2 style={{ margin: 0, fontSize: isA5?'13pt':'17pt', fontWeight: 900, color: '#1f2937', letterSpacing: '-0.3pt' }}>{settings.storeName || 'متجري'}</h2>
                            {settings.storeSubtitle && <p style={{ margin: '1mm 0 0', fontSize: isA5?'7pt':'8pt', color: '#6b7280' }}>{settings.storeSubtitle}</p>}
                          </div>
                        </div>
                        <div style={{ fontSize: titleFs, fontWeight: 900, color: titleColor, letterSpacing: '-0.8pt' }}>فاتورة مبيعات</div>
                      </div>

                      {/* شريط ميتا الفاتورة الأفقي */}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: isA5?'1.5mm':'2mm', marginBottom: isA5?'2mm':'3mm', padding: isA5?'2mm 2.5mm':'2.5mm 3.5mm', background: 'white', border: '1px solid #e5e7eb', borderRadius: isA5?'2mm':'2.5mm', position: 'relative', zIndex: 1 }}>
                        {[
                          { ic: '📄', lbl: 'رقم الفاتورة', val: previewInvoice.invoiceNumber },
                          { ic: '📅', lbl: 'التاريخ', val: fmtDate(previewInvoice.date) },
                          { ic: '💳', lbl: 'طريقة الدفع', val: payLabel },
                          { ic: '🗄', lbl: 'المصدر', val: previewInvoice.sourceType === 'sale' ? 'مبيعات' : previewInvoice.sourceType === 'supplierInvoice' ? 'شراء' : previewInvoice.sourceType === 'debt' ? 'دين' : 'يدوي' }
                        ].map((m, i) => (
                          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: isA5?'2mm':'2.5mm', minWidth: 0 }}>
                            <div style={{ width: isA5?'7mm':'9mm', height: isA5?'7mm':'9mm', background: tableColor + '15', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: isA5?'8pt':'10pt', flexShrink: 0 }}>{m.ic}</div>
                            <div style={{ minWidth: 0, lineHeight: 1.2 }}>
                              <div style={{ color: '#9ca3af', fontSize: isA5?'6.5pt':'7.5pt' }}>{m.lbl}</div>
                              <div style={{ color: '#1f2937', fontSize: isA5?'8.5pt':'9.5pt', fontWeight: 800 }}>{m.val}</div>
                            </div>
                          </div>
                        ))}
                      </div>

                      {/* كرت العميل الأفقي */}
                      <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: isA5?'2mm':'2.5mm', padding: isA5?'2mm 3mm':'2.5mm 4mm', marginBottom: isA5?'3mm':'4mm', display: 'flex', alignItems: 'center', gap: isA5?'3mm':'4mm', flexWrap: 'wrap', fontSize: bodyFs, position: 'relative', zIndex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '1.5mm', color: tableColor, fontWeight: 900, fontSize: isA5?'9pt':'10pt', whiteSpace: 'nowrap', paddingLeft: arcPos === 'left' ? 0 : `${isA5?'3mm':'4mm'}`, paddingRight: arcPos === 'left' ? `${isA5?'3mm':'4mm'}` : 0, borderRight: arcPos === 'left' ? '1px solid #e5e7eb' : 'none', borderLeft: arcPos === 'left' ? 'none' : '1px solid #e5e7eb', flexDirection: arcPos === 'left' ? 'row-reverse' : 'row' }}>
                          <span>👤</span><span>بيانات العميل</span>
                        </div>
                        <div style={{ display: 'flex', gap: isA5?'3mm':'5mm', flexWrap: 'wrap', flex: 1 }}>
                          {previewInvoice.customer.name && <span style={{ color: '#6b7280', whiteSpace: 'nowrap' }}>الاسم: <b style={{ color: '#1f2937', marginRight: '1mm', fontWeight: 700 }}>{previewInvoice.customer.name}</b></span>}
                          {previewInvoice.customer.phone && <span style={{ color: '#6b7280', whiteSpace: 'nowrap' }}>الجوال: <b style={{ color: '#1f2937', marginRight: '1mm', fontWeight: 700 }} dir="ltr">{previewInvoice.customer.phone}</b></span>}
                          {previewInvoice.customer.address && <span style={{ color: '#6b7280', whiteSpace: 'nowrap' }}>العنوان: <b style={{ color: '#1f2937', marginRight: '1mm', fontWeight: 700 }}>{previewInvoice.customer.address}</b></span>}
                          {previewInvoice.customer.taxId && <span style={{ color: '#6b7280', whiteSpace: 'nowrap' }}>ر.ضريبي: <b style={{ color: '#1f2937', marginRight: '1mm', fontWeight: 700 }}>{previewInvoice.customer.taxId}</b></span>}
                        </div>
                      </div>

                      {/* جدول المنتجات */}
                      <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0, marginTop: isA5?'2mm':'3mm', fontSize: bodyFs, position: 'relative', zIndex: 1 }}>
                        <thead>
                          <tr style={{ background: tableColor, color: 'white' }}>
                            {['#', 'الصنف', 'الكمية', 'سعر الوحدة', 'الخصم', 'ضريبة القيمة', 'الإجمالي'].map((h, idx, arr) => (
                              <th key={h} style={{
                                padding: isA5?'2.5mm 2mm':'3.5mm 2mm', textAlign: 'center', fontWeight: 700, fontSize: isA5?'8.5pt':'9.5pt',
                                borderRadius: idx === 0 ? `0 ${isA5?'2mm':'2.5mm'} 0 0` : idx === arr.length - 1 ? `${isA5?'2mm':'2.5mm'} 0 0 0` : 0
                              }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {previewInvoice.items.map((it, i) => {
                            const gross = it.quantity * it.unitPrice;
                            const taxVal = Math.max(0, gross - it.discount) * (it.taxRate / 100);
                            return (
                              <tr key={i} style={{ borderBottom: '1px solid #f3f4f6' }}>
                                <td style={{ padding: isA5?'3mm 2mm':'4.5mm 2mm', textAlign: 'center', borderBottom: '1px solid #f3f4f6', fontFamily: 'Courier New', color: '#4b5563' }}>{i + 1}</td>
                                <td style={{ padding: isA5?'3mm 2mm':'4.5mm 2mm', textAlign: 'right', borderBottom: '1px solid #f3f4f6', fontWeight: 600, color: '#1f2937' }}>
                                  {it.productName}
                                  {it.details && <div style={{ color: '#9ca3af', fontSize: isA5?'7pt':'8pt', fontWeight: 'normal', marginTop: '0.5mm' }}>{it.details}</div>}
                                </td>
                                <td style={{ padding: isA5?'3mm 2mm':'4.5mm 2mm', textAlign: 'center', borderBottom: '1px solid #f3f4f6', fontFamily: 'Courier New', color: '#4b5563' }}>{it.quantity}</td>
                                <td style={{ padding: isA5?'3mm 2mm':'4.5mm 2mm', textAlign: 'center', borderBottom: '1px solid #f3f4f6', fontFamily: 'Courier New', color: '#4b5563' }}>{it.unitPrice.toFixed(2)}</td>
                                <td style={{ padding: isA5?'3mm 2mm':'4.5mm 2mm', textAlign: 'center', borderBottom: '1px solid #f3f4f6', fontFamily: 'Courier New', color: '#4b5563' }}>{it.discount.toFixed(2)}</td>
                                <td style={{ padding: isA5?'3mm 2mm':'4.5mm 2mm', textAlign: 'center', borderBottom: '1px solid #f3f4f6', fontFamily: 'Courier New', color: '#4b5563' }}>{taxVal.toFixed(2)}</td>
                                <td style={{ padding: isA5?'3mm 2mm':'4.5mm 2mm', textAlign: 'center', borderBottom: '1px solid #f3f4f6', fontWeight: 900, color: tableColor }}>{it.total.toFixed(2)}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>

                      {/* ملخص + معلومات الدفع */}
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: isA5?'4mm':'6mm', marginTop: isA5?'4mm':'6mm', position: 'relative', zIndex: 1 }}>
                        <div style={{ background: 'white', border: '1px solid #e5e7eb', borderRadius: isA5?'2mm':'2.5mm', padding: isA5?'3mm':'4mm' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '2mm', color: tableColor, fontWeight: 900, fontSize: isA5?'10pt':'11pt', marginBottom: '2mm', flexDirection: arcPos === 'left' ? 'row-reverse' : 'row' }}>
                            <span>💳</span><span>معلومات الدفع</span>
                          </div>
                          <div style={{ fontSize: bodyFs, color: '#4b5563', padding: '0.8mm 0' }}>طريقة الدفع: <b style={{ color: '#1f2937' }}>{payLabel}</b></div>
                          {previewInvoice.notes && <div style={{ marginTop: '2mm', fontSize: bodyFs, color: '#4b5563' }}><b style={{ color: tableColor }}>ملاحظة:</b><br/>{previewInvoice.notes}</div>}
                        </div>
                        <div style={{ border: '1px solid #e5e7eb', borderRadius: isA5?'2mm':'2.5mm', overflow: 'hidden' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', padding: isA5?'2mm 4mm':'2.5mm 5mm', fontSize: bodyFs, color: '#4b5563', borderBottom: '1px dashed #e5e7eb' }}><span>المجموع الفرعي:</span><b style={{ color: '#1f2937', fontWeight: 800 }}>{previewInvoice.subtotal.toFixed(2)} {cur}</b></div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', padding: isA5?'2mm 4mm':'2.5mm 5mm', fontSize: bodyFs, color: '#4b5563', borderBottom: '1px dashed #e5e7eb' }}><span>إجمالي الضريبة:</span><b style={{ color: '#1f2937', fontWeight: 800 }}>{previewInvoice.totalTax.toFixed(2)} {cur}</b></div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', padding: isA5?'2mm 4mm':'2.5mm 5mm', fontSize: bodyFs, color: '#4b5563' }}><span>إجمالي الخصم:</span><b style={{ color: previewInvoice.totalDiscount > 0 ? '#dc2626' : '#1f2937', fontWeight: 800 }}>{previewInvoice.totalDiscount > 0 ? '-' : ''}{previewInvoice.totalDiscount.toFixed(2)} {cur}</b></div>
                          <div style={{ background: tableColor, color: 'white', padding: isA5?'3mm 4mm':'4mm 5mm', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: isA5?'11pt':'13pt', fontWeight: 800 }}>الإجمالي:</span>
                            <span style={{ fontSize: isA5?'13pt':'16pt', fontWeight: 900 }}>{previewInvoice.total.toFixed(2)} {cur}</span>
                          </div>
                        </div>
                      </div>

                      {/* الشروط والأحكام */}
                      {previewInvoice.terms && (
                        <div style={{ marginTop: isA5?'4mm':'6mm', borderTop: '1px solid #e5e7eb', paddingTop: isA5?'3mm':'4mm', display: 'grid', gridTemplateColumns: 'auto 4px 1fr', gap: isA5?'3mm':'4mm', alignItems: 'center', position: 'relative', zIndex: 1 }}>
                          <div style={{ fontWeight: 900, color: arcColor, fontSize: isA5?'9pt':'10pt', whiteSpace: 'nowrap' }}>📋 الشروط والأحكام</div>
                          <div style={{ width: 3, background: arcColor, minHeight: isA5?'6mm':'8mm', borderRadius: 2 }}/>
                          <div style={{ color: '#6b7280', fontSize: bodyFs, lineHeight: 1.5, textAlign: 'right' }}>{previewInvoice.terms}</div>
                        </div>
                      )}

                      {/* الذيل الرفيع */}
                      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: footH, borderTop: '1px solid #e5e7eb', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', alignItems: 'center', padding: `0 ${pageSidePad}`, fontSize: isA5?'7pt':'8pt', color: '#6b7280' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '2.5mm' }}>
                          <div style={{ width: isA5?'10mm':'12mm', height: isA5?'10mm':'12mm', flexShrink: 0 }}>
                            <QRCodeSVG id="preview-qr-svg" value={previewInvoice.invoiceNumber} size={isA5?38:46} level="M"/>
                          </div>
                          <div style={{ color: '#9ca3af', fontSize: isA5?'7pt':'7.5pt', lineHeight: 1.3 }}>امسح الرمز للتحقق<br/>من صحة الفاتورة</div>
                        </div>
                        <div style={{ textAlign: 'center' }}>
                          <div><span style={{ color: arcColor, fontSize: isA5?'10pt':'12pt' }}>♥</span> <span style={{ color: footerColor, fontWeight: 700 }}>شكراً لتعاملكم معنا</span></div>
                          <div style={{ color: '#9ca3af', fontSize: isA5?'7pt':'7.5pt', marginTop: '0.5mm' }}>نتطلع لخدمتكم دائماً</div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: '2mm', flexDirection: arcPos === 'left' ? 'row' : 'row-reverse' }}>
                          <div style={{ width: isA5?'7mm':'9mm', height: isA5?'7mm':'9mm', color: tableColor }}>
                            <svg viewBox="0 0 24 24" width="100%" height="100%"><path d="M3 3h2l2 12h12l2-8H7" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round"/><circle cx="10" cy="20" r="1.5" fill="currentColor"/><circle cx="17" cy="20" r="1.5" fill="currentColor"/></svg>
                          </div>
                          <div style={{ color: '#6b7280', fontSize: isA5?'7pt':'8pt', fontWeight: 700, textAlign: arcPos === 'left' ? 'left' : 'right' }}>
                            <b style={{ display: 'block', color: '#1f2937', fontSize: isA5?'8pt':'9pt' }}>{settings.storeName || 'متجري'}</b>
                            {settings.storeSubtitle}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════ ماسح QR للفاتورة ═══════════ */}
      {scannerOpen && (
        <BarcodeScanner
          onScan={(code) => { setScannerOpen(false); findAndImportById(code); }}
          onClose={() => setScannerOpen(false)}
        />
      )}

      {/* ═══════════ Flash Toast لنتيجة المسح/الاستيراد ═══════════ */}
      {scanFlash && (
        <div className={`fixed top-4 inset-x-4 md:inset-x-auto md:right-6 md:w-96 z-[115] px-4 py-3 rounded-2xl shadow-2xl flex items-center gap-2 text-sm font-bold ${scanFlash.ok ? 'bg-green-500 text-white' : 'bg-red-500 text-white'}`}>
          <ScanLine size={16}/> <span className="flex-1">{scanFlash.msg}</span>
          <button onClick={() => setScanFlash(null)}><X size={14}/></button>
        </div>
      )}

      {/* ═══════════ شريط التراجع (Undo Toast) ═══════════ */}
      {undoDelete && (
        <div className="fixed bottom-24 md:bottom-6 start-4 end-4 md:start-auto md:end-6 md:w-96 z-[110] bg-gray-900 text-white px-4 py-3 rounded-2xl shadow-2xl flex items-center gap-3">
          <span className="text-sm flex-1 truncate">
            🗑 {undoDelete.type === 'invoice'
              ? `${t.deleted_invoice || 'حُذفت فاتورة'}: ${undoDelete.data.invoiceNumber}`
              : `${t.deleted_item || 'حُذف بند'}: ${undoDelete.data.item.productName || '(فارغ)'}`}
          </span>
          <span className="text-xs text-gray-400 font-black w-5 text-center">{undoDelete.timeLeft}</span>
          <button onClick={restoreLastDelete}
            className="text-primary font-black text-sm hover:underline whitespace-nowrap flex items-center gap-1">
            <RotateCcw size={14}/> {t.undo || 'تراجع'}
          </button>
        </div>
      )}

      {/* ═══════════ modal حماية حذف فاتورة محرّرة ═══════════ */}
      {delPassModal && (
        <div className="fixed inset-0 bg-black/80 z-[120] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-5 w-full max-w-sm shadow-2xl">
            <div className="flex items-center gap-2 mb-2"><Shield size={18} className="text-red-500"/><h3 className="font-black dark:text-white text-sm">{t.confirm_delete || 'تأكيد الحذف'}</h3></div>
            <p className="text-xs text-gray-500 mb-2">{t.delete || 'حذف'}: <strong>{delPassModal.inv.invoiceNumber}</strong></p>
            {delPassModal.wrong && <p className="text-xs text-red-500 font-bold mb-1">❌ {t.wrong_password || 'كلمة المرور خاطئة'}</p>}
            <input type="password" autoFocus value={delPassModal.input}
              onChange={e => setDelPassModal(p => p ? { ...p, input: e.target.value, wrong: false } : null)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  if ((window as any).__matjariValidateAdminPass?.(delPassModal.input)) {
                    const inv = delPassModal.inv;
                    setDelPassModal(null);
                    performDeleteInvoice(inv);
                  } else setDelPassModal(p => p ? { ...p, wrong: true, input: '' } : null);
                }
              }}
              placeholder="••••••"
              className={`w-full px-3 py-2.5 rounded-xl border ${delPassModal.wrong ? 'border-red-400' : 'border-gray-200 dark:border-gray-600'} bg-white dark:bg-gray-700 text-sm text-center mb-3 focus:outline-none dark:text-white`}/>
            <div className="flex gap-2">
              <button onClick={() => setDelPassModal(null)} className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 text-sm font-bold text-gray-600 dark:text-gray-400">{t.cancel || 'إلغاء'}</button>
              <button onClick={() => {
                if ((window as any).__matjariValidateAdminPass?.(delPassModal.input)) {
                  const inv = delPassModal.inv;
                  setDelPassModal(null);
                  performDeleteInvoice(inv);
                } else setDelPassModal(p => p ? { ...p, wrong: true, input: '' } : null);
              }} className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-sm font-bold">{t.confirm || 'تأكيد'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
