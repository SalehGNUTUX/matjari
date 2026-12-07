import React, { useState, useMemo } from 'react';
import { askConfirm } from './PasswordDialog';
import { CountdownRing } from './CountdownRing';
import {
  Search, Plus, Trash2, Edit2, Truck, Phone, Mail, MapPin, X, ChevronDown, ChevronUp,
  RotateCcw, Shield, FileText, Receipt, DollarSign, Calendar, Camera, ImageIcon, AlertCircle, CheckCircle2
} from 'lucide-react';
import {
  Supplier, Product, AppSettings, User, Language,
  SupplierInvoice, SupplierInvoiceItem, SupplierDebt, SupplierDebtPayment
} from '../types';

interface SuppliersProps {
  suppliers: Supplier[];
  setSuppliers: React.Dispatch<React.SetStateAction<Supplier[]>>;
  products: Product[];
  settings: AppSettings;
  currentUser: User;
  t?: any;
  onNavigateToInventory?: () => void;
  supplierInvoices?: SupplierInvoice[];
  setSupplierInvoices?: React.Dispatch<React.SetStateAction<SupplierInvoice[]>>;
  supplierDebts?: SupplierDebt[];
  setSupplierDebts?: React.Dispatch<React.SetStateAction<SupplierDebt[]>>;
}

const EMOJI_MAP: Record<string, string> = {
  'غذاء': '🍖', 'food': '🍖', 'nourriture': '🍖',
  'دواء': '💊', 'حيوان': '🐾', 'طيور': '🦜', 'سمك': '🐟',
  'أدوات': '🔧', 'منظفات': '🧴', 'cleaning': '🧴',
  'إلكترونيات': '💻', 'electronics': '💻',
};

const getEmoji = (cat?: string) => {
  if (!cat) return '📦';
  const c = cat.toLowerCase();
  for (const [k, v] of Object.entries(EMOJI_MAP)) if (c.includes(k)) return v;
  return '📦';
};

const compressImage = (dataUrl: string, maxSize = 800, quality = 0.7): Promise<string> =>
  new Promise(resolve => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const ratio = Math.min(maxSize / img.width, maxSize / img.height, 1);
      canvas.width = Math.round(img.width * ratio);
      canvas.height = Math.round(img.height * ratio);
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });

export const Suppliers: React.FC<SuppliersProps> = ({
  suppliers, setSuppliers, products, settings, currentUser, t = {},
  supplierInvoices = [], setSupplierInvoices,
  supplierDebts = [], setSupplierDebts
}) => {
  type ViewKey = 'suppliers' | 'invoices' | 'debts';
  const [view, setView] = useState<ViewKey>('suppliers');

  // ─── الموردون ──────────────────────────────────────────────────
  const [search, setSearch]           = useState('');
  const [expandedId, setExpandedId]   = useState<string|null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editing, setEditing]         = useState<Supplier|null>(null);
  const [form, setForm]               = useState<Partial<Supplier>>({});
  const [undoDelete, setUndoDelete]   = useState<{supplier:Supplier,timer:any,timeLeft:number}|null>(null);
  const [passModal, setPassModal]     = useState<{show:boolean,supplier:Supplier|null,input:string,wrong:boolean}>({show:false,supplier:null,input:'',wrong:false});

  // ─── فواتير الشراء ────────────────────────────────────────────
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [invForm, setInvForm] = useState<Partial<SupplierInvoice>>({});
  const [invItems, setInvItems] = useState<SupplierInvoiceItem[]>([]);
  const [invSearch, setInvSearch] = useState('');
  const [viewingInvoice, setViewingInvoice] = useState<SupplierInvoice|null>(null);

  // ─── ديون الموردين ────────────────────────────────────────────
  const [paymentModal, setPaymentModal] = useState<{debt:SupplierDebt,amount:string,notes:string}|null>(null);
  const [debtSearch, setDebtSearch] = useState('');

  // ─── modal مشترك للحماية بكلمة المرور ──────────────────────────
  const [actionPass, setActionPass] = useState<{title:string, message:string, onConfirm:()=>void, input:string, wrong:boolean}|null>(null);

  const guardAction = (settingKey: keyof NonNullable<AppSettings['security']>, title: string, message: string, action: () => void) => {
    const needsPass = !!(settings.security as any)?.[settingKey];
    if (!needsPass) { action(); return; }
    setActionPass({ title, message, onConfirm: action, input: '', wrong: false });
  };

  const isAdmin = currentUser.role === 'admin';
  const isRTL   = settings.interfaceLanguage === Language.AR;
  const cur = settings.currency;

  // Undo timer
  React.useEffect(() => {
    if (!undoDelete) return;
    const iv = setInterval(() => setUndoDelete(p => p ? (p.timeLeft <= 1 ? (clearInterval(p.timer), null) : {...p,timeLeft:p.timeLeft-1}) : null), 1000);
    return () => clearInterval(iv);
  }, [undoDelete]);

  const filtered = useMemo(() => {
    if (!search) return suppliers;
    const q = search.toLowerCase();
    return suppliers.filter(s => s.name.toLowerCase().includes(q) || s.phone?.includes(search) || s.category?.toLowerCase().includes(q));
  }, [suppliers, search]);

  const filteredInvoices = useMemo(() => {
    if (!invSearch) return supplierInvoices.slice().sort((a,b) => b.date - a.date);
    const q = invSearch.toLowerCase();
    return supplierInvoices.filter(i =>
      i.supplierName.toLowerCase().includes(q) ||
      (i.invoiceNumber || '').toLowerCase().includes(q) ||
      i.items.some(it => it.productName.toLowerCase().includes(q))
    ).sort((a,b) => b.date - a.date);
  }, [supplierInvoices, invSearch]);

  const filteredDebts = useMemo(() => {
    let list = supplierDebts.filter(d => d.status !== 'paid');
    if (debtSearch) {
      const q = debtSearch.toLowerCase();
      list = list.filter(d => d.supplierName.toLowerCase().includes(q));
    }
    return list.sort((a,b) => b.createdAt - a.createdAt);
  }, [supplierDebts, debtSearch]);

  const productCount = (supplierId: string) => products.filter(p => p.supplierId === supplierId).length;

  // ─── إجراءات الموردين ─────────────────────────────────────────
  const openAdd = () => {
    setEditing(null); setForm({ name:'',phone:'',email:'',address:'',category:'',notes:'' });
    setIsModalOpen(true);
  };
  const openEdit = (s: Supplier) => {
    setEditing(s); setForm({ name:s.name, phone:s.phone||'', email:s.email||'', address:s.address||'', category:s.category||'', notes:s.notes||'' });
    setIsModalOpen(true); setExpandedId(null);
  };

  const handleSave = () => {
    if (!form.name?.trim()) return;
    if (editing) {
      setSuppliers(prev => prev.map(s => s.id === editing.id ? {...s,...form} as Supplier : s));
    } else {
      const ns: Supplier = { id:`SUP_${Date.now()}`, name:form.name!, phone:form.phone||'', productType: form.productType||'', email:form.email||'', address:form.address||'', category:form.category||'', notes:form.notes||'', createdAt:new Date().toISOString() };
      setSuppliers(prev => [ns, ...prev]);
    }
    setIsModalOpen(false); setEditing(null);
  };

  const doDelete = (s: Supplier) => {
    setSuppliers(prev => prev.filter(x => x.id !== s.id));
    if (undoDelete?.timer) clearInterval(undoDelete.timer);
    const timer = setInterval(() => {}, 1000);
    setUndoDelete({ supplier:s, timer, timeLeft:10 });
    setExpandedId(null);
  };

  const handleDelete = (s: Supplier) => {
    if (!isAdmin) return;
    if (settings.security?.confirmDeleteSuppliers) {
      setPassModal({show:true,supplier:s,input:'',wrong:false});
    } else doDelete(s);
  };

  const copy = (text: string) => navigator.clipboard?.writeText(text).catch(()=>{});

  // ─── إجراءات الفواتير ─────────────────────────────────────────
  const openInvoiceModal = () => {
    if (!suppliers.length) { alert(t.no_suppliers_first || 'أضف مورّداً واحداً على الأقل قبل إنشاء فاتورة شراء'); return; }
    setInvForm({
      supplierId: suppliers[0].id,
      supplierName: suppliers[0].name,
      invoiceNumber: '',
      date: Date.now(),
      discount: 0,
      taxRate: 0,
      paymentMethod: 'cash',
      amountPaid: 0,
      notes: '',
    });
    setInvItems([{ productName:'', quantity:1, unitCost:0, total:0 }]);
    setInvoiceModalOpen(true);
  };

  const updateItem = (i: number, patch: Partial<SupplierInvoiceItem>) => {
    setInvItems(prev => prev.map((it, idx) => {
      if (idx !== i) return it;
      const merged = { ...it, ...patch };
      merged.total = (merged.quantity || 0) * (merged.unitCost || 0);
      return merged;
    }));
  };

  const addItem = () => setInvItems(prev => [...prev, { productName:'', quantity:1, unitCost:0, total:0 }]);
  const removeItem = (i: number) => setInvItems(prev => prev.filter((_, idx) => idx !== i));

  const invoiceSubtotal = useMemo(() => invItems.reduce((sum, it) => sum + (it.total || 0), 0), [invItems]);

  const handlePaperInvoiceUpload = async (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      const compressed = await compressImage(reader.result as string, 1200, 0.7);
      setInvForm(p => ({ ...p, paperInvoiceImage: compressed }));
    };
    reader.readAsDataURL(file);
  };

  const saveInvoice = () => {
    if (!invForm.supplierId) { alert(t.select_supplier || 'اختر مورّداً'); return; }
    const validItems = invItems.filter(it => it.productName.trim() && it.quantity > 0);
    if (!validItems.length) { alert(t.add_invoice_items || 'أضف عنصراً واحداً على الأقل'); return; }
    const subtotal = validItems.reduce((s, it) => s + it.total, 0);
    const discount = Math.max(0, invForm.discount || 0);
    const taxRate = Math.max(0, invForm.taxRate || 0);
    const taxableAmount = Math.max(0, subtotal - discount);
    const tax = taxableAmount * taxRate / 100;
    const total = taxableAmount + tax;
    const amountPaid = invForm.paymentMethod === 'debt' ? (invForm.amountPaid || 0) : total;
    const supplier = suppliers.find(s => s.id === invForm.supplierId)!;
    const inv: SupplierInvoice = {
      id: `SINV_${Date.now()}`,
      supplierId: invForm.supplierId!,
      supplierName: supplier.name,
      invoiceNumber: invForm.invoiceNumber || '',
      date: invForm.date || Date.now(),
      items: validItems,
      subtotal,
      discount,
      taxRate,
      tax,
      total,
      paymentMethod: invForm.paymentMethod as 'cash'|'card'|'debt',
      amountPaid,
      paperInvoiceImage: invForm.paperInvoiceImage,
      notes: invForm.notes || '',
      createdBy: currentUser.id,
      createdAt: Date.now(),
    };
    setSupplierInvoices?.(prev => [inv, ...prev]);

    // إنشاء دين تلقائي إذا كانت طريقة الدفع دين أو المدفوع أقل من الإجمالي
    const remaining = total - amountPaid;
    if (remaining > 0 && setSupplierDebts) {
      const debt: SupplierDebt = {
        id: `SDEBT_${Date.now()}`,
        supplierId: supplier.id,
        supplierName: supplier.name,
        invoiceId: inv.id,
        amount: total,
        paidAmount: amountPaid,
        remainingAmount: remaining,
        status: amountPaid > 0 ? 'partial' : 'pending',
        payments: amountPaid > 0 ? [{
          id: `SPAY_${Date.now()}`, amount: amountPaid, paidAt: Date.now(), paidBy: currentUser.id,
          notes: t.initial_payment || 'دفعة عند الإنشاء',
        }] : [],
        createdAt: Date.now(),
        createdBy: currentUser.id,
      };
      setSupplierDebts(prev => [debt, ...prev]);
    }
    setInvoiceModalOpen(false);
  };

  const deleteInvoice = (id: string) => {
    if (!isAdmin) return;
    const doIt = () => {
      setSupplierInvoices?.(prev => prev.filter(i => i.id !== id));
      setSupplierDebts?.(prev => prev.filter(d => d.invoiceId !== id));
      setViewingInvoice(null);
    };
    const inv = supplierInvoices.find(i => i.id === id);
    guardAction(
      'confirmDeleteSupplierInvoice',
      t.confirm_delete_invoice || 'حذف فاتورة شراء',
      `${inv?.supplierName || ''} — ${inv?.total.toFixed(2) || ''} ${cur}`,
      () => { askConfirm(t.confirm_delete_invoice || 'حذف هذه الفاتورة نهائياً؟ سيُحذف الدين المرتبط بها أيضاً.').then(y => { if (y) doIt(); }); }
    );
  };

  // ─── إجراءات الديون ───────────────────────────────────────────
  const recordPayment = async () => {
    if (!paymentModal) return;
    const amt = parseFloat(paymentModal.amount);
    if (!amt || amt <= 0) { alert(t.invalid_amount || 'مبلغ غير صالح'); return; }
    if (amt > paymentModal.debt.remainingAmount + 0.001) {
      if (!await askConfirm(t.exceeds_remaining || `المبلغ أكبر من المتبقي. متابعة؟`)) return;
    }
    guardAction(
      'confirmRecordSupplierPayment',
      t.confirm_record_payment || 'تأكيد تسجيل دفعة',
      `${paymentModal.debt.supplierName} — ${amt.toFixed(2)} ${cur}`,
      performPayment
    );
  };

  const performPayment = () => {
    if (!paymentModal) return;
    const amt = parseFloat(paymentModal.amount);
    setSupplierDebts?.(prev => prev.map(d => {
      if (d.id !== paymentModal.debt.id) return d;
      const newPaid = d.paidAmount + amt;
      const newRem = Math.max(0, d.amount - newPaid);
      const status = newRem === 0 ? 'paid' : newPaid > 0 ? 'partial' : 'pending';
      return {
        ...d,
        paidAmount: newPaid,
        remainingAmount: newRem,
        status: status as 'pending'|'partial'|'paid',
        payments: [...d.payments, {
          id: `SPAY_${Date.now()}`,
          amount: amt,
          paidAt: Date.now(),
          paidBy: currentUser.id,
          notes: paymentModal.notes,
        }]
      };
    }));
    setPaymentModal(null);
  };

  // ─── الإحصاءات السريعة ────────────────────────────────────────
  const stats = useMemo(() => ({
    suppliers: suppliers.length,
    invoices: supplierInvoices.length,
    activeDebts: supplierDebts.filter(d => d.status !== 'paid').length,
    totalDebt: supplierDebts.filter(d => d.status !== 'paid').reduce((s, d) => s + d.remainingAmount, 0),
  }), [suppliers, supplierInvoices, supplierDebts]);

  const fmtDate = (ts: number) => new Date(ts).toLocaleDateString(isRTL ? 'ar-MA' : 'fr-FR');

  // ──────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4 font-cairo" dir={isRTL?'rtl':'ltr'}>

      {/* Undo toast */}
      {undoDelete && (
        <div className="fixed bottom-24 md:bottom-6 start-4 end-4 md:start-auto md:end-6 md:w-80 z-50 bg-gray-900 text-white px-4 py-3 rounded-2xl shadow-2xl flex items-center gap-3">
          <span className="text-sm flex-1 truncate">🗑️ {undoDelete.supplier.name}</span>
          <CountdownRing seconds={undoDelete.timeLeft} total={10} />
          <button onClick={() => { if(undoDelete.timer) clearInterval(undoDelete.timer); setSuppliers(p=>[undoDelete.supplier,...p]); setUndoDelete(null); }}
            className="text-primary font-black text-sm hover:underline whitespace-nowrap flex items-center gap-1">
            <RotateCcw size={14}/> {t.undo||'تراجع'}
          </button>
        </div>
      )}

      {/* Password modal */}
      {passModal.show && (
        <div className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-5 w-full max-w-sm shadow-2xl">
            <div className="flex items-center gap-2 mb-2"><Shield size={18} className="text-red-500"/><h3 className="font-black dark:text-white text-sm">{t.confirm_delete||'تأكيد الحذف'}</h3></div>
            <p className="text-xs text-gray-500 mb-1">{t.delete||'حذف'}: <strong>{passModal.supplier?.name}</strong></p>
            {passModal.wrong && <p className="text-xs text-red-500 font-bold mb-1">❌ {t.wrong_password||'كلمة المرور خاطئة'}</p>}
            <input type="password" autoFocus value={passModal.input}
              onChange={e => setPassModal(p=>({...p,input:e.target.value,wrong:false}))}
              onKeyDown={e => { if(e.key==='Enter') { if((window as any).__matjariValidateAdminPass?.(passModal.input)){doDelete(passModal.supplier!);setPassModal({show:false,supplier:null,input:'',wrong:false});}else setPassModal(p=>({...p,wrong:true,input:''})); } }}
              placeholder="••••••"
              className={`w-full px-3 py-2.5 rounded-xl border ${passModal.wrong?'border-red-400':'border-gray-200 dark:border-gray-600'} bg-white dark:bg-gray-700 text-sm text-center mb-3 focus:outline-none dark:text-white`} />
            <div className="flex gap-2">
              <button onClick={()=>setPassModal({show:false,supplier:null,input:'',wrong:false})} className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 text-sm font-bold text-gray-600 dark:text-gray-400">{t.cancel||'إلغاء'}</button>
              <button onClick={()=>{ if((window as any).__matjariValidateAdminPass?.(passModal.input)){doDelete(passModal.supplier!);setPassModal({show:false,supplier:null,input:'',wrong:false});}else setPassModal(p=>({...p,wrong:true,input:''})); }} className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-sm font-bold">{t.confirm||'تأكيد'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Stats Bar */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <div className="bg-white dark:bg-gray-800 rounded-2xl p-3 border border-gray-100 dark:border-gray-700 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center"><Truck size={18} className="text-blue-500"/></div>
          <div>
            <p className="text-[10px] text-gray-400 font-bold">{t.suppliers||'موردون'}</p>
            <p className="text-base font-black dark:text-white">{stats.suppliers}</p>
          </div>
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-2xl p-3 border border-gray-100 dark:border-gray-700 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-green-100 dark:bg-green-900/30 flex items-center justify-center"><Receipt size={18} className="text-green-500"/></div>
          <div>
            <p className="text-[10px] text-gray-400 font-bold">{t.purchase_invoices||'فواتير شراء'}</p>
            <p className="text-base font-black dark:text-white">{stats.invoices}</p>
          </div>
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-2xl p-3 border border-gray-100 dark:border-gray-700 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-orange-100 dark:bg-orange-900/30 flex items-center justify-center"><AlertCircle size={18} className="text-orange-500"/></div>
          <div>
            <p className="text-[10px] text-gray-400 font-bold">{t.active_debts||'ديون نشطة'}</p>
            <p className="text-base font-black dark:text-white">{stats.activeDebts}</p>
          </div>
        </div>
        <div className="bg-white dark:bg-gray-800 rounded-2xl p-3 border border-gray-100 dark:border-gray-700 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-red-100 dark:bg-red-900/30 flex items-center justify-center"><DollarSign size={18} className="text-red-500"/></div>
          <div>
            <p className="text-[10px] text-gray-400 font-bold">{t.total_supplier_debt||'إجمالي الديون'}</p>
            <p className="text-base font-black dark:text-white">{stats.totalDebt.toFixed(2)} <span className="text-[9px] opacity-60">{cur}</span></p>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-100 dark:bg-gray-800 p-1 rounded-2xl">
        {([
          {id:'suppliers', label: t.suppliers||'الموردون', icon: <Truck size={14}/>},
          {id:'invoices', label: t.purchase_invoices||'فواتير الشراء', icon: <Receipt size={14}/>},
          {id:'debts', label: t.supplier_debts||'ديون الموردين', icon: <DollarSign size={14}/>},
        ] as {id:ViewKey,label:string,icon:any}[]).map(tb => (
          <button key={tb.id} onClick={()=>setView(tb.id)}
            className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold transition-all ${
              view === tb.id ? 'bg-white dark:bg-gray-700 text-primary shadow' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
            }`}>
            {tb.icon} <span className="hidden sm:inline">{tb.label}</span>
          </button>
        ))}
      </div>

      {/* ════════ VIEW: SUPPLIERS ════════ */}
      {view === 'suppliers' && (
        <>
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-black text-gray-800 dark:text-white flex items-center gap-2"><Truck size={18} className="text-primary"/>{t.suppliers||'الموردون'}</h2>
              <p className="text-xs text-gray-500">{filtered.length} {t.supplier||'مورد'}</p>
            </div>
            {isAdmin && (
              <button onClick={openAdd} className="flex items-center gap-2 bg-primary text-white px-4 py-2.5 rounded-xl font-bold text-sm shadow hover:bg-primary/90 transition-all">
                <Plus size={16}/> {t.add_supplier||'إضافة'}
              </button>
            )}
          </div>

          <div className="relative">
            <Search size={15} className="absolute top-3 start-3 text-gray-400"/>
            <input type="text" value={search} onChange={e=>setSearch(e.target.value)}
              placeholder={t.search||'بحث...'}
              className="w-full ps-9 pe-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm focus:outline-none focus:ring-2 focus:ring-primary dark:text-white"/>
          </div>

          <div className="space-y-2">
            {filtered.length === 0 ? (
              <div className="text-center py-16 text-gray-400">
                <Truck size={48} className="mx-auto mb-3 opacity-30"/>
                <p className="font-bold">{t.no_suppliers||'لا يوجد موردون'}</p>
              </div>
            ) : filtered.map(s => {
              const isExpanded = expandedId === s.id;
              const pCount = productCount(s.id);
              const sDebt = supplierDebts.filter(d => d.supplierId === s.id && d.status !== 'paid').reduce((sum, d) => sum + d.remainingAmount, 0);
              return (
                <div key={s.id} className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 overflow-hidden">
                  <button onClick={()=>setExpandedId(isExpanded?null:s.id)}
                    className="w-full flex items-center justify-between px-4 py-3 gap-3 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors">
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center text-lg flex-shrink-0">
                        {getEmoji(s.category)}
                      </div>
                      <div className="flex-1 min-w-0 text-start">
                        <div className="font-bold text-sm text-gray-800 dark:text-white truncate">{s.name}</div>
                        <div className="text-xs text-gray-500 flex items-center gap-2 flex-wrap">
                          {s.category && <span>{s.category}</span>}
                          {pCount > 0 && <span className="text-primary font-bold">{pCount} {t.products||'منتج'}</span>}
                          {sDebt > 0 && <span className="text-red-500 font-bold">دين: {sDebt.toFixed(2)} {cur}</span>}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {s.phone && <span className="hidden sm:inline text-[10px] text-gray-400" dir="ltr">{s.phone}</span>}
                      {isExpanded ? <ChevronUp size={16} className="text-gray-400"/> : <ChevronDown size={16} className="text-gray-400"/>}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="px-4 pb-4 border-t border-gray-100 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50">
                      <div className="mt-3 space-y-1.5 text-xs">
                        {s.phone && <div className="flex items-center gap-2 text-gray-600 dark:text-gray-400"><Phone size={12}/><span dir="ltr">{s.phone}</span><button onClick={()=>copy(s.phone)} className="text-primary ms-auto">نسخ</button></div>}
                        {s.email && <div className="flex items-center gap-2 text-gray-600 dark:text-gray-400"><Mail size={12}/><span className="truncate">{s.email}</span></div>}
                        {s.address && <div className="flex items-center gap-2 text-gray-600 dark:text-gray-400"><MapPin size={12}/><span>{s.address}</span></div>}
                        {s.notes && <div className="text-gray-500 italic">📝 {s.notes}</div>}
                        {pCount > 0 && (
                          <div className="mt-2 bg-primary/5 rounded-xl p-2 text-center">
                            <span className="font-bold text-primary">{pCount}</span> {t.products_in_inventory||'منتج في المخزون'}
                          </div>
                        )}
                      </div>
                      {isAdmin && (
                        <div className="flex gap-2 mt-3">
                          <button onClick={()=>openEdit(s)} className="flex-1 flex items-center justify-center gap-1.5 bg-primary/10 text-primary py-2 rounded-xl text-xs font-bold hover:bg-primary hover:text-white transition-all">
                            <Edit2 size={13}/> {t.edit||'تعديل'}
                          </button>
                          <button onClick={()=>handleDelete(s)} className="flex items-center justify-center gap-1.5 bg-red-50 dark:bg-red-900/20 text-red-500 px-4 py-2 rounded-xl text-xs font-bold hover:bg-red-100 transition-all">
                            <Trash2 size={13}/>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ════════ VIEW: INVOICES ════════ */}
      {view === 'invoices' && (
        <>
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-black text-gray-800 dark:text-white flex items-center gap-2"><Receipt size={18} className="text-primary"/>{t.purchase_invoices||'فواتير الشراء'}</h2>
              <p className="text-xs text-gray-500">{filteredInvoices.length} {t.invoice||'فاتورة'}</p>
            </div>
            {isAdmin && (
              <button onClick={openInvoiceModal} className="flex items-center gap-2 bg-primary text-white px-4 py-2.5 rounded-xl font-bold text-sm shadow hover:bg-primary/90 transition-all">
                <Plus size={16}/> {t.new_invoice||'فاتورة جديدة'}
              </button>
            )}
          </div>

          <div className="relative">
            <Search size={15} className="absolute top-3 start-3 text-gray-400"/>
            <input type="text" value={invSearch} onChange={e=>setInvSearch(e.target.value)}
              placeholder={t.search_invoice || 'بحث برقم الفاتورة أو اسم المورد...'}
              className="w-full ps-9 pe-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm focus:outline-none focus:ring-2 focus:ring-primary dark:text-white"/>
          </div>

          <div className="space-y-2">
            {filteredInvoices.length === 0 ? (
              <div className="text-center py-16 text-gray-400">
                <Receipt size={48} className="mx-auto mb-3 opacity-30"/>
                <p className="font-bold">{t.no_invoices||'لا توجد فواتير شراء بعد'}</p>
              </div>
            ) : filteredInvoices.map(inv => (
              <div key={inv.id} onClick={() => setViewingInvoice(inv)}
                className="bg-white dark:bg-gray-800 rounded-2xl p-3 border border-gray-100 dark:border-gray-700 cursor-pointer hover:border-primary transition-colors">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    {inv.paperInvoiceImage && <ImageIcon size={14} className="text-blue-500 flex-shrink-0"/>}
                    <div className="min-w-0 flex-1">
                      <p className="font-bold text-sm text-gray-800 dark:text-white truncate">{inv.supplierName}</p>
                      <p className="text-xs text-gray-500 flex items-center gap-2 flex-wrap">
                        {inv.invoiceNumber && <span>#{inv.invoiceNumber}</span>}
                        <span><Calendar size={10} className="inline"/> {fmtDate(inv.date)}</span>
                        <span>{inv.items.length} {t.items||'صنف'}</span>
                      </p>
                    </div>
                  </div>
                  <div className="text-end flex-shrink-0">
                    <p className="font-black text-primary text-sm">{inv.total.toFixed(2)} <span className="text-[9px] opacity-60">{cur}</span></p>
                    <p className={`text-[10px] font-bold ${inv.paymentMethod==='debt'?'text-red-500':inv.paymentMethod==='card'?'text-blue-500':'text-green-500'}`}>
                      {inv.paymentMethod === 'cash' ? (t.cash||'نقداً') : inv.paymentMethod === 'card' ? (t.card||'بطاقة') : (t.debt||'دين')}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* ════════ VIEW: DEBTS ════════ */}
      {view === 'debts' && (
        <>
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-black text-gray-800 dark:text-white flex items-center gap-2"><DollarSign size={18} className="text-primary"/>{t.supplier_debts||'ديون الموردين'}</h2>
              <p className="text-xs text-gray-500">{filteredDebts.length} {t.debt||'دين'} — {stats.totalDebt.toFixed(2)} {cur}</p>
            </div>
          </div>

          <div className="relative">
            <Search size={15} className="absolute top-3 start-3 text-gray-400"/>
            <input type="text" value={debtSearch} onChange={e=>setDebtSearch(e.target.value)}
              placeholder={t.search_supplier_debt || 'بحث باسم المورد...'}
              className="w-full ps-9 pe-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm focus:outline-none focus:ring-2 focus:ring-primary dark:text-white"/>
          </div>

          <div className="space-y-2">
            {filteredDebts.length === 0 ? (
              <div className="text-center py-16 text-gray-400">
                <CheckCircle2 size={48} className="mx-auto mb-3 opacity-30 text-green-400"/>
                <p className="font-bold">{t.no_supplier_debts||'لا توجد ديون نشطة'}</p>
              </div>
            ) : filteredDebts.map(d => (
              <div key={d.id} className="bg-white dark:bg-gray-800 rounded-2xl p-3 border border-gray-100 dark:border-gray-700">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-sm text-gray-800 dark:text-white truncate">{d.supplierName}</p>
                    <p className="text-[10px] text-gray-500">{fmtDate(d.createdAt)}</p>
                  </div>
                  <div className="text-end flex-shrink-0">
                    <p className="font-black text-red-500 text-base">{d.remainingAmount.toFixed(2)} <span className="text-[9px] opacity-60">{cur}</span></p>
                    <p className="text-[10px] text-gray-500">{t.of||'من'} {d.amount.toFixed(2)}</p>
                  </div>
                </div>
                <div className="w-full bg-gray-100 dark:bg-gray-700 rounded-full h-1.5 mb-2">
                  <div className="bg-primary h-1.5 rounded-full transition-all" style={{width: `${Math.min(100, (d.paidAmount / d.amount) * 100)}%`}}/>
                </div>
                {isAdmin && (
                  <div className="flex gap-2">
                    <button onClick={() => setPaymentModal({debt: d, amount: '', notes: ''})}
                      className="flex-1 flex items-center justify-center gap-1.5 bg-green-500 text-white py-2 rounded-xl text-xs font-bold hover:bg-green-600 transition-all">
                      <DollarSign size={13}/> {t.record_payment||'تسجيل دفعة'}
                    </button>
                  </div>
                )}
                {d.payments.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-gray-100 dark:border-gray-700 text-[10px] text-gray-500 space-y-1">
                    <p className="font-bold">{t.payment_history||'سجل الدفعات'} ({d.payments.length}):</p>
                    {d.payments.slice(-3).reverse().map(p => (
                      <p key={p.id}>• {fmtDate(p.paidAt)} — <span className="text-green-500 font-bold">{p.amount.toFixed(2)} {cur}</span>{p.notes && ` (${p.notes})`}</p>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {/* ════════ Add/Edit Supplier Modal ════════ */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-3">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md shadow-2xl flex flex-col overflow-hidden" style={{maxHeight:'calc(100vh - 80px)'}}>
            <div className="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-700 flex-shrink-0">
              <h3 className="font-black text-gray-800 dark:text-white text-base">{editing?(t.edit_supplier||'تعديل مورد'):(t.add_supplier||'إضافة مورد')}</h3>
              <button onClick={()=>{setIsModalOpen(false);setEditing(null);}} className="text-gray-400 p-1"><X size={20}/></button>
            </div>
            <div className="overflow-y-auto flex-1 p-4 space-y-3">
              {[
                {key:'name',label:(t.supplier_name||'الاسم')+' *',type:'text',ph:t.supplier_name_placeholder||'اسم المورد'},
                {key:'phone',label:t.phone||'الهاتف',type:'tel',ph:'06XXXXXXXX'},
                {key:'email',label:t.email||'البريد',type:'email',ph:'example@domain.com'},
                {key:'address',label:t.address||'العنوان',type:'text',ph:t.address_placeholder||'العنوان'},
                {key:'category',label:t.category||'الفئة',type:'text',ph:t.eg_food||'غذاء، إلكترونيات...'},
                {key:'notes',label:t.notes||'ملاحظات',type:'text',ph:t.notes_placeholder||'ملاحظات...'},
              ].map(f=>(
                <div key={f.key}>
                  <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{f.label}</label>
                  <input type={f.type} value={(form as any)[f.key]||''} onChange={e=>setForm(p=>({...p,[f.key]:e.target.value}))} placeholder={f.ph}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-primary dark:text-white"/>
                </div>
              ))}
            </div>
            <div className="p-4 border-t border-gray-100 dark:border-gray-700 flex gap-2 flex-shrink-0">
              <button onClick={()=>{setIsModalOpen(false);setEditing(null);}} className="flex-1 py-3 rounded-xl border border-gray-200 dark:border-gray-600 text-sm font-bold text-gray-600 dark:text-gray-400">{t.cancel||'إلغاء'}</button>
              <button onClick={handleSave} disabled={!form.name?.trim()} className="flex-1 py-3 rounded-xl bg-primary text-white text-sm font-bold disabled:opacity-50">{editing?(t.update||'تحديث'):(t.add_supplier||'إضافة')}</button>
            </div>
          </div>
        </div>
      )}

      {/* ════════ New Invoice Modal ════════ */}
      {invoiceModalOpen && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-3">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-2xl shadow-2xl flex flex-col overflow-hidden" style={{maxHeight:'calc(100vh - 40px)'}}>
            <div className="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-700 flex-shrink-0">
              <h3 className="font-black text-gray-800 dark:text-white text-base flex items-center gap-2"><Receipt size={18} className="text-primary"/>{t.new_purchase_invoice||'فاتورة شراء جديدة'}</h3>
              <button onClick={()=>setInvoiceModalOpen(false)} className="text-gray-400 p-1"><X size={20}/></button>
            </div>
            <div className="overflow-y-auto flex-1 p-4 space-y-3">
              {/* المورد + رقم الفاتورة + التاريخ */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.supplier||'المورد'} *</label>
                  <select value={invForm.supplierId || ''} onChange={e => {
                    const sup = suppliers.find(s => s.id === e.target.value);
                    setInvForm(p => ({...p, supplierId: e.target.value, supplierName: sup?.name || ''}));
                  }} className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white">
                    {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.invoice_number||'رقم الفاتورة'}</label>
                  <input type="text" value={invForm.invoiceNumber || ''} onChange={e=>setInvForm(p=>({...p,invoiceNumber:e.target.value}))} placeholder="INV-001"
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
                </div>
                <div>
                  <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.date||'التاريخ'}</label>
                  <input type="date" value={invForm.date ? new Date(invForm.date).toISOString().slice(0,10) : ''}
                    onChange={e=>setInvForm(p=>({...p, date: new Date(e.target.value).getTime()}))}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
                </div>
              </div>

              {/* عناصر الفاتورة */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-gray-600 dark:text-gray-400">{t.items||'الأصناف'} *</label>
                  <button onClick={addItem} className="text-xs text-primary font-bold flex items-center gap-1"><Plus size={12}/>{t.add_item||'إضافة صنف'}</button>
                </div>
                {invItems.map((it, i) => (
                  <div key={i} className="grid grid-cols-12 gap-2 items-center bg-gray-50 dark:bg-gray-900/30 p-2 rounded-xl">
                    <input type="text" value={it.productName} onChange={e=>updateItem(i, {productName: e.target.value})}
                      placeholder={t.product_name||'اسم المنتج'}
                      className="col-span-5 px-2 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm dark:text-white"/>
                    <input type="number" value={it.quantity || ''} onChange={e=>updateItem(i, {quantity: parseFloat(e.target.value) || 0})}
                      onFocus={e=>e.target.select()} placeholder={t.qty||'كمية'}
                      className="col-span-2 px-2 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-center dark:text-white"/>
                    <input type="number" step="0.01" value={it.unitCost || ''} onChange={e=>updateItem(i, {unitCost: parseFloat(e.target.value) || 0})}
                      onFocus={e=>e.target.select()} placeholder={t.unit_cost||'سعر الوحدة'}
                      className="col-span-3 px-2 py-2 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-center dark:text-white"/>
                    <div className="col-span-1 text-xs font-bold text-primary text-center">{it.total.toFixed(2)}</div>
                    <button onClick={()=>removeItem(i)} className="col-span-1 text-red-500 p-1 hover:bg-red-50 dark:hover:bg-red-900/20 rounded">
                      <X size={14}/>
                    </button>
                  </div>
                ))}
                <div className="text-end text-sm font-black text-primary">
                  {t.subtotal||'المجموع الفرعي'}: {invoiceSubtotal.toFixed(2)} {cur}
                </div>
              </div>

              {/* الخصم + نسبة الضريبة */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.discount||'الخصم'} ({cur})</label>
                  <input type="number" step="0.01" min="0" value={invForm.discount || ''} onChange={e=>setInvForm(p=>({...p,discount: parseFloat(e.target.value) || 0}))} onFocus={e=>e.target.select()}
                    placeholder="0"
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
                </div>
                <div>
                  <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.tax_rate||'نسبة الضريبة'} (%)</label>
                  <input type="number" step="0.01" min="0" max="100" value={invForm.taxRate || ''} onChange={e=>setInvForm(p=>({...p,taxRate: parseFloat(e.target.value) || 0}))} onFocus={e=>e.target.select()}
                    placeholder="0"
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
                </div>
              </div>

              {/* طريقة الدفع + المدفوع */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.payment_method||'طريقة الدفع'}</label>
                  <select value={invForm.paymentMethod || 'cash'} onChange={e=>setInvForm(p=>({...p,paymentMethod: e.target.value as any}))}
                    className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white">
                    <option value="cash">{t.cash||'نقداً'}</option>
                    <option value="card">{t.card||'بطاقة'}</option>
                    <option value="debt">{t.debt||'دين (آجل)'}</option>
                  </select>
                </div>
                {invForm.paymentMethod === 'debt' && (
                  <div>
                    <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.amount_paid||'المبلغ المدفوع'}</label>
                    <input type="number" step="0.01" value={invForm.amountPaid || ''} onChange={e=>setInvForm(p=>({...p,amountPaid: parseFloat(e.target.value) || 0}))} onFocus={e=>e.target.select()}
                      className="w-full px-3 py-2.5 rounded-xl border border-orange-200 dark:border-orange-600 bg-orange-50 dark:bg-orange-900/20 text-sm dark:text-white"/>
                  </div>
                )}
              </div>

              {/* ملخص الحساب */}
              {(() => {
                const sub = invoiceSubtotal;
                const dis = Math.max(0, invForm.discount || 0);
                const rate = Math.max(0, invForm.taxRate || 0);
                const taxable = Math.max(0, sub - dis);
                const taxVal = taxable * rate / 100;
                const total = taxable + taxVal;
                return (
                  <div className="bg-primary/5 rounded-xl p-3 space-y-1 text-xs">
                    <div className="flex justify-between"><span className="text-gray-500">{t.subtotal||'المجموع الفرعي'}:</span><span className="font-bold dark:text-white">{sub.toFixed(2)} {cur}</span></div>
                    {dis > 0 && <div className="flex justify-between"><span className="text-gray-500">{t.discount||'الخصم'}:</span><span className="font-bold text-red-500">-{dis.toFixed(2)} {cur}</span></div>}
                    {rate > 0 && <div className="flex justify-between"><span className="text-gray-500">{t.tax||'الضريبة'} ({rate}%):</span><span className="font-bold dark:text-white">{taxVal.toFixed(2)} {cur}</span></div>}
                    <div className="border-t border-gray-200 dark:border-gray-600 pt-1 flex justify-between text-base"><span className="font-bold dark:text-white">{t.total||'الإجمالي'}:</span><span className="font-black text-primary">{total.toFixed(2)} {cur}</span></div>
                  </div>
                );
              })()}

              {/* صورة الفاتورة الورقية */}
              <div>
                <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.paper_invoice_photo||'صورة الفاتورة الورقية'}</label>
                {invForm.paperInvoiceImage ? (
                  <div className="relative">
                    <img src={invForm.paperInvoiceImage} alt="paper-invoice" className="w-full max-h-48 object-contain rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/30"/>
                    <button onClick={()=>setInvForm(p=>({...p, paperInvoiceImage: undefined}))} className="absolute top-2 end-2 bg-red-500 text-white p-1 rounded-full">
                      <X size={14}/>
                    </button>
                  </div>
                ) : (
                  <label className="flex items-center justify-center gap-2 py-4 rounded-xl border-2 border-dashed border-gray-300 dark:border-gray-600 cursor-pointer hover:border-primary transition-colors">
                    <Camera size={18} className="text-gray-400"/>
                    <span className="text-xs text-gray-500 font-bold">{t.upload_paper_invoice||'التقاط/رفع صورة'}</span>
                    <input type="file" accept="image/*" capture="environment" className="hidden"
                      onChange={e => { const f = e.target.files?.[0]; if (f) handlePaperInvoiceUpload(f); }}/>
                  </label>
                )}
              </div>

              {/* ملاحظات */}
              <div>
                <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.notes||'ملاحظات'}</label>
                <textarea value={invForm.notes || ''} onChange={e=>setInvForm(p=>({...p,notes:e.target.value}))} rows={2}
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"/>
              </div>
            </div>
            <div className="p-4 border-t border-gray-100 dark:border-gray-700 flex gap-2 flex-shrink-0">
              <button onClick={()=>setInvoiceModalOpen(false)} className="flex-1 py-3 rounded-xl border border-gray-200 dark:border-gray-600 text-sm font-bold text-gray-600 dark:text-gray-400">{t.cancel||'إلغاء'}</button>
              <button onClick={saveInvoice} className="flex-1 py-3 rounded-xl bg-primary text-white text-sm font-bold">{t.save_invoice||'حفظ الفاتورة'}</button>
            </div>
          </div>
        </div>
      )}

      {/* ════════ Invoice Details Modal ════════ */}
      {viewingInvoice && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-3">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-lg shadow-2xl flex flex-col overflow-hidden" style={{maxHeight:'calc(100vh - 40px)'}}>
            <div className="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-700 flex-shrink-0">
              <h3 className="font-black text-gray-800 dark:text-white text-base flex items-center gap-2"><Receipt size={18} className="text-primary"/>{viewingInvoice.invoiceNumber || viewingInvoice.id}</h3>
              <button onClick={()=>setViewingInvoice(null)} className="text-gray-400 p-1"><X size={20}/></button>
            </div>
            <div className="overflow-y-auto flex-1 p-4 space-y-3 text-sm">
              <div className="flex justify-between"><span className="text-gray-500">{t.supplier||'المورد'}:</span><span className="font-bold dark:text-white">{viewingInvoice.supplierName}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">{t.date||'التاريخ'}:</span><span className="dark:text-white">{fmtDate(viewingInvoice.date)}</span></div>
              <div className="flex justify-between"><span className="text-gray-500">{t.payment_method||'طريقة الدفع'}:</span><span className="dark:text-white">{viewingInvoice.paymentMethod==='cash'?'نقداً':viewingInvoice.paymentMethod==='card'?'بطاقة':'دين'}</span></div>
              <div className="border-t border-gray-200 dark:border-gray-700 pt-2">
                <p className="font-bold mb-2 dark:text-white">{t.items||'الأصناف'}:</p>
                {viewingInvoice.items.map((it, i) => (
                  <div key={i} className="flex justify-between text-xs py-1 border-b border-gray-100 dark:border-gray-700/50">
                    <span className="dark:text-gray-300">{it.productName} ×{it.quantity}</span>
                    <span className="font-bold text-primary">{it.total.toFixed(2)} {cur}</span>
                  </div>
                ))}
              </div>
              <div className="flex justify-between"><span className="text-gray-500">{t.subtotal||'المجموع الفرعي'}:</span><span className="dark:text-white">{viewingInvoice.subtotal.toFixed(2)} {cur}</span></div>
              {viewingInvoice.discount && viewingInvoice.discount > 0 && (
                <div className="flex justify-between"><span className="text-gray-500">{t.discount||'الخصم'}:</span><span className="text-red-500">-{viewingInvoice.discount.toFixed(2)} {cur}</span></div>
              )}
              {viewingInvoice.tax > 0 && (
                <div className="flex justify-between"><span className="text-gray-500">{t.tax||'الضريبة'}{viewingInvoice.taxRate ? ` (${viewingInvoice.taxRate}%)` : ''}:</span><span className="dark:text-white">{viewingInvoice.tax.toFixed(2)} {cur}</span></div>
              )}
              <div className="flex justify-between text-base font-black"><span className="text-gray-700 dark:text-gray-200">{t.total||'الإجمالي'}:</span><span className="text-primary">{viewingInvoice.total.toFixed(2)} {cur}</span></div>
              {viewingInvoice.paymentMethod === 'debt' && viewingInvoice.amountPaid < viewingInvoice.total && (
                <div className="bg-orange-50 dark:bg-orange-900/20 p-2 rounded-xl text-xs">
                  <p className="font-bold text-orange-600">⚠ {t.unpaid_balance||'متبقي'}: {(viewingInvoice.total - viewingInvoice.amountPaid).toFixed(2)} {cur}</p>
                </div>
              )}
              {viewingInvoice.notes && <div className="text-xs text-gray-500 italic">📝 {viewingInvoice.notes}</div>}
              {viewingInvoice.paperInvoiceImage && (
                <div>
                  <p className="text-xs font-bold mb-1 text-gray-600">{t.paper_invoice||'الفاتورة الورقية'}:</p>
                  <img src={viewingInvoice.paperInvoiceImage} alt="paper-invoice" className="w-full max-h-96 object-contain rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/30"/>
                </div>
              )}
            </div>
            {isAdmin && (
              <div className="p-3 border-t border-gray-100 dark:border-gray-700 flex-shrink-0">
                <button onClick={()=>deleteInvoice(viewingInvoice.id)} className="w-full py-2.5 rounded-xl bg-red-500/10 text-red-500 text-xs font-bold hover:bg-red-500 hover:text-white transition-all flex items-center justify-center gap-1.5">
                  <Trash2 size={13}/> {t.delete_invoice||'حذف الفاتورة'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ════════ Payment Modal ════════ */}
      {paymentModal && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-3">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-sm shadow-2xl p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-black text-gray-800 dark:text-white text-sm flex items-center gap-2"><DollarSign size={16} className="text-green-500"/>{t.record_payment||'تسجيل دفعة'}</h3>
              <button onClick={()=>setPaymentModal(null)} className="text-gray-400 p-1"><X size={18}/></button>
            </div>
            <div className="bg-gray-50 dark:bg-gray-900/50 p-3 rounded-xl mb-3 space-y-1 text-xs">
              <p className="font-bold dark:text-white">{paymentModal.debt.supplierName}</p>
              <p className="text-gray-500">{t.remaining||'المتبقي'}: <span className="text-red-500 font-bold">{paymentModal.debt.remainingAmount.toFixed(2)} {cur}</span></p>
            </div>
            <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.amount||'المبلغ'} *</label>
            <input type="number" step="0.01" value={paymentModal.amount} autoFocus
              onChange={e=>setPaymentModal(p => p ? {...p, amount: e.target.value} : null)}
              placeholder="0.00"
              className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-base font-bold text-center mb-3 dark:text-white"/>
            <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">{t.notes||'ملاحظات'}</label>
            <input type="text" value={paymentModal.notes}
              onChange={e=>setPaymentModal(p => p ? {...p, notes: e.target.value} : null)}
              placeholder={t.payment_notes||'مرجع، تاريخ، ...'}
              className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-xs mb-3 dark:text-white"/>
            <div className="flex gap-2">
              <button onClick={()=>setPaymentModal(null)} className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 text-sm font-bold text-gray-600 dark:text-gray-400">{t.cancel||'إلغاء'}</button>
              <button onClick={recordPayment} className="flex-1 py-2.5 rounded-xl bg-green-500 text-white text-sm font-bold">{t.save_payment||'حفظ الدفعة'}</button>
            </div>
          </div>
        </div>
      )}

      {/* ════════ Action Password Guard Modal ════════ */}
      {actionPass && (
        <div className="fixed inset-0 bg-black/80 z-[110] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl p-5 w-full max-w-sm shadow-2xl">
            <div className="flex items-center gap-2 mb-2"><Shield size={18} className="text-red-500"/><h3 className="font-black dark:text-white text-sm">{actionPass.title}</h3></div>
            <p className="text-xs text-gray-500 mb-2">{actionPass.message}</p>
            {actionPass.wrong && <p className="text-xs text-red-500 font-bold mb-1">❌ {t.wrong_password||'كلمة المرور خاطئة'}</p>}
            <input type="password" autoFocus value={actionPass.input}
              onChange={e => setActionPass(p => p ? {...p, input: e.target.value, wrong: false} : null)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  if ((window as any).__matjariValidateAdminPass?.(actionPass.input)) {
                    const cb = actionPass.onConfirm; setActionPass(null); cb();
                  } else setActionPass(p => p ? {...p, wrong: true, input: ''} : null);
                }
              }}
              placeholder="••••••"
              className={`w-full px-3 py-2.5 rounded-xl border ${actionPass.wrong?'border-red-400':'border-gray-200 dark:border-gray-600'} bg-white dark:bg-gray-700 text-sm text-center mb-3 focus:outline-none dark:text-white`}/>
            <div className="flex gap-2">
              <button onClick={()=>setActionPass(null)} className="flex-1 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 text-sm font-bold text-gray-600 dark:text-gray-400">{t.cancel||'إلغاء'}</button>
              <button onClick={()=>{
                if ((window as any).__matjariValidateAdminPass?.(actionPass.input)) {
                  const cb = actionPass.onConfirm; setActionPass(null); cb();
                } else setActionPass(p => p ? {...p, wrong: true, input: ''} : null);
              }} className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-sm font-bold">{t.confirm||'تأكيد'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
