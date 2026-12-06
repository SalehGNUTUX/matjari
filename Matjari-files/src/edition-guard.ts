/**
 * Edition Guard — v2.9.7
 *
 * Single source of truth لتمييز النسخة المُجمَّعة (FOSS vs Commercial)
 * وحالة الترخيص (trial/licensed/expired).
 *
 * تُضبط عبر متغيّرات Vite عند البناء:
 *   VITE_EDITION=foss          → النسخة المفتوحة (افتراضي)
 *   VITE_EDITION=commercial    → النسخة التجارية (تبدأ تجريبية)
 *   VITE_TRIAL_DAYS=14         → مدة التجريب (يوم)
 *   VITE_TRIAL_INVOICE_LIMIT=50 → سقف الفواتير في التجريب
 */

export type Edition = 'foss' | 'commercial';
export type LicenseStatus = 'foss' | 'trial' | 'licensed' | 'expired' | 'over-limit';

const EDITION: Edition = (import.meta as any).env?.VITE_EDITION === 'commercial' ? 'commercial' : 'foss';
const TRIAL_DAYS = Number((import.meta as any).env?.VITE_TRIAL_DAYS) || 14;
const TRIAL_INVOICE_LIMIT = Number((import.meta as any).env?.VITE_TRIAL_INVOICE_LIMIT) || 50;

// مفاتيح localStorage للترخيص
const LK_INSTALL_DATE = '__matjari_install_date';   // ISO string لتاريخ أول تشغيل
const LK_LICENSE_KEY = '__matjari_license_key';     // مفتاح التفعيل المُخزَّن (مشفَّر لاحقاً)
const LK_LICENSE_DATA = '__matjari_license_data';   // payload المُتحقَّق منه

// ──────────────────────────────────────────────────────────────
// Edition checks
// ──────────────────────────────────────────────────────────────
export const isFoss = (): boolean => EDITION === 'foss';
export const isCommercial = (): boolean => EDITION === 'commercial';
export const getEdition = (): Edition => EDITION;

// ──────────────────────────────────────────────────────────────
// Install date (يُسجَّل عند أول تشغيل)
// ──────────────────────────────────────────────────────────────
export const getInstallDate = (): Date => {
  let stored = localStorage.getItem(LK_INSTALL_DATE);
  if (!stored) {
    stored = new Date().toISOString();
    localStorage.setItem(LK_INSTALL_DATE, stored);
  }
  return new Date(stored);
};

// ──────────────────────────────────────────────────────────────
// License key storage
// ──────────────────────────────────────────────────────────────
export interface StoredLicense {
  key: string;
  payload: {
    storeID?: string;
    email?: string;
    plan?: string;
    issuedAt: number;
    expiresAt?: number;  // 0 = مدى الحياة
  };
}

export const getStoredLicense = (): StoredLicense | null => {
  try {
    const key = localStorage.getItem(LK_LICENSE_KEY);
    const dataRaw = localStorage.getItem(LK_LICENSE_DATA);
    if (!key || !dataRaw) return null;
    return { key, payload: JSON.parse(dataRaw) };
  } catch { return null; }
};

export const saveLicense = (key: string, payload: StoredLicense['payload']): void => {
  localStorage.setItem(LK_LICENSE_KEY, key);
  localStorage.setItem(LK_LICENSE_DATA, JSON.stringify(payload));
};

export const clearLicense = (): void => {
  localStorage.removeItem(LK_LICENSE_KEY);
  localStorage.removeItem(LK_LICENSE_DATA);
};

// ──────────────────────────────────────────────────────────────
// Status computation
// ──────────────────────────────────────────────────────────────
export interface LicenseState {
  edition: Edition;
  status: LicenseStatus;
  trialDaysRemaining: number;
  trialInvoicesUsed: number;
  trialInvoicesRemaining: number;
  licenseKey?: string;
  licenseEmail?: string;
  licenseExpiresAt?: Date;
}

/**
 * يحسب حالة الترخيص الحالية.
 * @param invoicesCount عدد الفواتير الحالي (sales + customInvoices)
 */
export const computeLicenseState = (invoicesCount: number): LicenseState => {
  // FOSS edition: لا قيود إطلاقاً
  if (isFoss()) {
    return {
      edition: 'foss',
      status: 'foss',
      trialDaysRemaining: Infinity,
      trialInvoicesUsed: invoicesCount,
      trialInvoicesRemaining: Infinity,
    };
  }

  // Commercial: تحقق من الترخيص أولاً
  const stored = getStoredLicense();
  if (stored && stored.payload) {
    const now = Date.now();
    const expiresAt = stored.payload.expiresAt || 0;
    if (expiresAt === 0 || expiresAt > now) {
      // مُفعَّل صالح
      return {
        edition: 'commercial',
        status: 'licensed',
        trialDaysRemaining: Infinity,
        trialInvoicesUsed: invoicesCount,
        trialInvoicesRemaining: Infinity,
        licenseKey: stored.key,
        licenseEmail: stored.payload.email,
        licenseExpiresAt: expiresAt > 0 ? new Date(expiresAt) : undefined,
      };
    }
    // الترخيص منتهي → نعود لحالة منتهية
  }

  // Commercial Trial
  const installDate = getInstallDate();
  const elapsedMs = Date.now() - installDate.getTime();
  const elapsedDays = Math.floor(elapsedMs / (1000 * 60 * 60 * 24));
  const remainingDays = Math.max(0, TRIAL_DAYS - elapsedDays);
  const invoicesRemaining = Math.max(0, TRIAL_INVOICE_LIMIT - invoicesCount);

  let status: LicenseStatus = 'trial';
  if (remainingDays <= 0) status = 'expired';
  else if (invoicesRemaining <= 0) status = 'over-limit';

  return {
    edition: 'commercial',
    status,
    trialDaysRemaining: remainingDays,
    trialInvoicesUsed: invoicesCount,
    trialInvoicesRemaining: invoicesRemaining,
  };
};

// ──────────────────────────────────────────────────────────────
// Helpers لاستخدامها مباشرة في المكوّنات
// ──────────────────────────────────────────────────────────────
export const isTrial = (state: LicenseState): boolean => state.status === 'trial';
export const isLicensed = (state: LicenseState): boolean => state.status === 'licensed';
export const isExpired = (state: LicenseState): boolean => state.status === 'expired';
export const isOverLimit = (state: LicenseState): boolean => state.status === 'over-limit';
export const isBlocked = (state: LicenseState): boolean => isExpired(state) || isOverLimit(state);
/** هل يجب إظهار العلامة المائية على الفواتير المطبوعة؟ */
export const shouldWatermark = (state: LicenseState): boolean => state.status === 'trial';
/** هل يجب إظهار شريط الترقية؟ */
export const shouldShowTrialBanner = (state: LicenseState): boolean =>
  state.status === 'trial' || state.status === 'expired' || state.status === 'over-limit';

export const TRIAL_CONFIG = { TRIAL_DAYS, TRIAL_INVOICE_LIMIT };
