export enum Language {
  AR = 'ar',
  EN = 'en',
  FR = 'fr'
}

export type UserRole = 'admin' | 'seller';

export interface User {
  id: string;
  username: string;
  password: string;
  role: UserRole;
  name: string;
  /** v2.9.10: مشرف المزامنة — يدير صلاحيات أجهزة المجموعة وسجلّها والتراجع (المدير يملكها دائماً) */
  syncAdmin?: boolean;
  language?: Language;
}

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  productType?: string;
  email?: string;
  address?: string;
  category?: string;
  notes?: string;
  createdAt?: string;
}

export interface SupplierInvoiceItem {
  productId?: string;
  productName: string;
  quantity: number;
  unitCost: number;
  total: number;
}

export interface SupplierInvoice {
  id: string;
  supplierId: string;
  supplierName: string;
  invoiceNumber?: string;
  date: number;
  items: SupplierInvoiceItem[];
  subtotal: number;
  discount?: number;     // قيمة الخصم
  taxRate?: number;      // نسبة الضريبة %
  tax: number;           // قيمة الضريبة المحسوبة
  total: number;
  paymentMethod: 'cash' | 'card' | 'debt';
  amountPaid: number;
  paperInvoiceImage?: string;
  notes?: string;
  createdBy: string;
  createdAt: number;
}

export interface SupplierDebtPayment {
  id: string;
  amount: number;
  paidAt: number;
  paidBy: string;
  notes?: string;
}

export interface CustomInvoiceItem {
  productId?: string;
  productName: string;
  details?: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  taxRate: number;
  total: number;
}

export interface CustomInvoice {
  id: string;
  invoiceNumber: string;
  date: number;
  paymentMethod: 'cash' | 'card' | 'debt' | 'transfer';
  customer: {
    id?: string;
    name: string;
    phone?: string;
    email?: string;
    address?: string;
    taxId?: string;
  };
  items: CustomInvoiceItem[];
  subtotal: number;
  totalDiscount: number;
  totalTax: number;
  total: number;
  notes?: string;
  terms?: string;
  sourceType?: 'sale' | 'supplierInvoice' | 'debt' | 'manual';
  sourceId?: string;
  createdBy: string;
  createdAt: number;
}

export interface SupplierDebt {
  id: string;
  supplierId: string;
  supplierName: string;
  invoiceId?: string;
  amount: number;
  paidAmount: number;
  remainingAmount: number;
  dueDate?: number;
  status: 'pending' | 'partial' | 'paid';
  payments: SupplierDebtPayment[];
  createdAt: number;
  createdBy: string;
  notes?: string;
}

export interface Product {
  id: string;
  name: string;
  barcode: string;
  price: number;               // سعر التجزئة
  priceWholesale?: number;     // سعر الجملة
  priceHalfWholesale?: number; // سعر نصف الجملة
  priceInstallment?: number;   // سعر التقسيط
  cost: number;
  stock: number;
  minStock: number;
  category: string;
  supplierId: string;
  image?: string;
  localBarcode?: string;       // رمز QR مولَّد للمنتجات بدون باركود
  salesStats: {
    monthly: number;
    semiAnnual: number;
    annual: number;
  };
}

export type SaleTypeKey = 'retail' | 'wholesale' | 'halfWholesale' | 'installment';

export interface CartItem extends Product {
  quantity: number;
  saleType?: SaleTypeKey;   // نوع البيع لهذا العنصر بالسلة
  cartKey?: string;         // مفتاح فريد: id_saleType
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email: string;
  address?: string;
  points: number;
  pointsRemainder: number;
  totalSpent: number;
  vouchersUsed: number;
  notes?: string;
  lastVisit?: number;
  createdAt: string;
  visitStats: {
    monthly: number;
    semiAnnual: number;
    annual: number;
  };
}

export interface Sale {
  id: string;
  timestamp: number;
  items: CartItem[];
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  amountPaid: number;
  changeDue: number;
  customerId?: string;
  customerName?: string;
  saleType?: SaleTypeKey;  // نوع البيع الرئيسي (أو mixed إن كانت مختلطة)
  pointsInfo?: {
    previous: number;
    earned: number;
    newTotal: number;
  };
  paymentMethod: 'cash' | 'card' | 'debt';
  sellerId: string;
  sellerName?: string;
  status?: 'completed' | 'returned' | 'partial_return';
  returnInfo?: {
    returnedAt: number;
    returnedBy: string;
    returnedItems: CartItem[];
    reason: string;
    refundAmount?: number;
  };
  notes?: string;
}

export interface Debt {
  id: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  amount: number;
  paidAmount: number;
  remainingAmount: number;
  saleId?: string;
  createdAt: number;
  dueDate?: number;
  status: 'pending' | 'partial' | 'paid';
  notes?: string;
  payments: DebtPayment[];
  createdBy: string;
}

export interface DebtPayment {
  id: string;
  amount: number;
  paidAt: number;
  receivedBy: string;
  notes?: string;
}

export interface EmployeeSession {
  id: string;
  userId: string;
  username: string;
  userName: string;
  loginAt: number;
  logoutAt?: number;
  salesCount: number;
  totalRevenue: number;
}

export type ZakatMadhab = 'hanafi' | 'maliki' | 'shafii' | 'hanbali';

export interface ZakatRecord {
  id: string;
  calculatedAt: number;
  madhab: ZakatMadhab;
  nisabGold: number;
  nisabSilver: number;
  cashAmount: number;
  inventoryValue: number;
  receivables: number;
  debtsOwed: number;
  zakatAmount: number;
  hawlDate?: number;
  notes?: string;
}

export type ReceiptSize = 'thermal' | 'thermal58' | 'A5' | 'A4';

export interface AppSettings {
  storeName: string;
  storeSubtitle: string;
  taxRate: number;
  currency: string;
  language: Language;
  receiptLanguage: Language;
  theme: 'light' | 'dark';
  receiptSize: ReceiptSize;
  printerConfig: {
    fontSize: number;
    density: 'light' | 'medium' | 'heavy';
    autoCut: boolean;
    thermalWidth: number;
  };
  enableCamera: boolean;
  enableHIDScanner: boolean;
  pointsSystemEnabled: boolean;
  loyaltyRate: number;
  minPointsForVoucher: number;
  security: {
    confirmDeleteInventory: boolean;
    confirmDeleteCustomers: boolean;
    confirmDeleteSuppliers: boolean;
    confirmDeleteUsers: boolean;
    adminPasswordRequiredForReset: boolean;
    autoBackupBeforeReset: boolean;
    maxBackupFiles: number;
    confirmDeleteSupplierInvoice?: boolean;
    confirmDeleteSupplierDebt?: boolean;
    confirmRecordSupplierPayment?: boolean;
    confirmDeleteCustomInvoice?: boolean;
  };
  autoDetectLanguage: boolean;
  interfaceLanguage: Language;
  zakatReminderEnabled: boolean;
  zakatHawlDate?: number;
  storeLogo?: string;          // شعار المتجر base64
  zakatMadhab: ZakatMadhab;
  enabledSaleTypes?: {         // أنواع البيع المتاحة في نقطة البيع
    retail: boolean;
    wholesale: boolean;
    halfWholesale: boolean;
    installment: boolean;
  };
  allowCartPriceEdit?: boolean;          // تعديل سعر المنتج في السلة (للمدير فقط)
  allowEmployeeCartPriceEdit?: boolean;  // منح الموظف صلاحية تعديل سعر السلة
  // تخصيص محرّر الفواتير
  invoiceColors?: {
    arc?: string;       // لون القوس
    title?: string;     // لون عنوان "فاتورة مبيعات"
    table?: string;     // لون رأس الجدول والإجمالي
    footer?: string;    // لون نصوص الذيل
    header?: string;    // (قديم — للتوافق)
    primary?: string;   // (قديم — للتوافق)
    accent?: string;    // (قديم — للتوافق)
  };
  invoicePaperSize?: 'A4' | 'A5';
  invoiceArcPosition?: 'left' | 'right';   // مكان القوس (وبداخله الشعار)
  invoiceTerms?: string;  // شروط افتراضية تظهر في كل فاتورة
}
