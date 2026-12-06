/**
 * LicenseActivation — modal لإدخال مفتاح التفعيل 24 حرف
 */

import React, { useState } from 'react';
import { Key, X, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { activateLicenseSimple, formatLicenseKey } from '../src/license-verifier';

interface Props {
  open: boolean;
  onClose: () => void;
  onActivated: () => void;
}

export const LicenseActivation: React.FC<Props> = ({ open, onClose, onActivated }) => {
  const [keyInput, setKeyInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  if (!open) return null;

  const handleActivate = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await activateLicenseSimple(keyInput, emailInput || undefined);
      if (!res.ok) {
        setError(res.error || 'فشل التفعيل');
      } else {
        setSuccess(true);
        setTimeout(() => {
          onActivated();
          // إعادة تحميل لتطبيق الحالة الجديدة على كامل التطبيق
          window.location.reload();
        }, 1500);
      }
    } catch (e: any) {
      setError(e?.message || 'خطأ غير متوقّع');
    }
    setBusy(false);
  };

  const handleKeyChange = (v: string) => {
    // تنسيق تلقائي مع dash كل 4 أحرف، حد 29 حرفاً (24 + 5 dashes)
    const formatted = formatLicenseKey(v).substring(0, 29);
    setKeyInput(formatted);
  };

  return (
    <div className="fixed inset-0 bg-black/80 z-[300] flex items-center justify-center p-4" dir="rtl">
      <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between p-4 border-b border-gray-100 dark:border-gray-700">
          <h3 className="font-black text-gray-800 dark:text-white flex items-center gap-2">
            <Key size={20} className="text-primary"/>
            تفعيل النسخة التجارية
          </h3>
          <button onClick={onClose} className="text-gray-400 p-1"><X size={20}/></button>
        </div>

        <div className="p-5 space-y-4">
          {success ? (
            <div className="text-center py-8 space-y-3">
              <CheckCircle2 className="mx-auto text-green-500" size={64}/>
              <p className="font-black text-lg text-gray-800 dark:text-white">تم التفعيل بنجاح!</p>
              <p className="text-sm text-gray-500">سيُعاد تحميل التطبيق...</p>
            </div>
          ) : (
            <>
              <p className="text-xs text-gray-600 dark:text-gray-300">
                أدخل مفتاح الترخيص الذي تلقّيته عند الشراء (24 حرف بصيغة XXXX-XXXX-XXXX-XXXX-XXXX-XXXX).
              </p>

              <div>
                <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">
                  مفتاح التفعيل *
                </label>
                <input
                  type="text"
                  value={keyInput}
                  onChange={e => handleKeyChange(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
                  className="w-full px-3 py-3 rounded-xl border-2 border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-base font-mono text-center tracking-wider dark:text-white focus:border-primary focus:outline-none"
                  dir="ltr"
                  autoFocus
                />
                <p className="text-[10px] text-gray-400 mt-1 text-center">
                  {keyInput.replace(/-/g, '').length}/24 حرف
                </p>
              </div>

              <div>
                <label className="text-xs font-bold text-gray-600 dark:text-gray-400 block mb-1">
                  البريد الإلكتروني (اختياري)
                </label>
                <input
                  type="email"
                  value={emailInput}
                  onChange={e => setEmailInput(e.target.value)}
                  placeholder="email@example.com"
                  className="w-full px-3 py-2.5 rounded-xl border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-sm dark:text-white"
                  dir="ltr"
                />
              </div>

              {error && (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 rounded-xl p-3 flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle size={14}/> {error}
                </div>
              )}

              <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl p-3 text-xs text-blue-700 dark:text-blue-300">
                💡 إن لم تشترِ بعد، يمكنك المتابعة بالنسخة التجريبية أو زيارة موقعنا للحصول على ترخيص.
              </div>
            </>
          )}
        </div>

        {!success && (
          <div className="p-4 border-t border-gray-100 dark:border-gray-700 flex gap-2">
            <button onClick={onClose}
              className="flex-1 py-3 rounded-xl border border-gray-200 dark:border-gray-600 text-sm font-bold text-gray-600 dark:text-gray-400">
              إلغاء
            </button>
            <button onClick={handleActivate}
              disabled={busy || keyInput.replace(/-/g, '').length !== 24}
              className="flex-1 py-3 rounded-xl bg-primary text-white text-sm font-black disabled:opacity-40 flex items-center justify-center gap-2">
              {busy ? <Loader2 size={16} className="animate-spin"/> : <Key size={16}/>}
              {busy ? 'جارٍ التحقق...' : 'تفعيل'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
