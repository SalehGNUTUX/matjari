/**
 * TrialBanner — شريط دائم يعرض حالة التجريب
 * يظهر فقط للنسخة التجارية في حالات: trial / expired / over-limit
 */

import React from 'react';
import { Clock, AlertTriangle, ShoppingCart } from 'lucide-react';
import { LicenseState, shouldShowTrialBanner } from '../src/edition-guard';

interface Props {
  state: LicenseState;
  onActivate: () => void;
  onBuy?: () => void;
}

export const TrialBanner: React.FC<Props> = ({ state, onActivate, onBuy }) => {
  if (!shouldShowTrialBanner(state)) return null;

  const isExpired = state.status === 'expired';
  const isOverLimit = state.status === 'over-limit';
  const isCritical = isExpired || isOverLimit;

  const bgColor = isCritical ? 'bg-red-500' : state.trialDaysRemaining <= 3 ? 'bg-orange-500' : 'bg-blue-500';

  let message: React.ReactNode;
  if (isExpired) {
    message = <><AlertTriangle size={14}/> انتهت الفترة التجريبية. <strong>فعّل الترخيص للمتابعة.</strong></>;
  } else if (isOverLimit) {
    message = <><AlertTriangle size={14}/> تجاوزت سقف الفواتير ({state.trialInvoicesUsed}/{state.trialInvoicesUsed + state.trialInvoicesRemaining}). <strong>فعّل الترخيص.</strong></>;
  } else {
    message = (
      <><Clock size={14}/>
        نسخة تجريبية — متبقّي <strong>{state.trialDaysRemaining}</strong> يوم
        و <strong>{state.trialInvoicesRemaining}</strong> فاتورة
      </>
    );
  }

  return (
    <div className={`${bgColor} text-white text-xs font-bold flex items-center justify-center gap-3 px-4 py-2 sticky top-0 z-[200] shadow-sm no-print`} dir="rtl">
      <span className="flex items-center gap-1.5">{message}</span>
      <div className="flex gap-2">
        {onBuy && (
          <button onClick={onBuy}
            className="bg-white/20 hover:bg-white/30 px-3 py-1 rounded-lg flex items-center gap-1 transition-colors">
            <ShoppingCart size={12}/> اشترِ
          </button>
        )}
        <button onClick={onActivate}
          className="bg-white text-gray-800 hover:bg-gray-100 px-3 py-1 rounded-lg font-black transition-colors">
          إدخال مفتاح التفعيل
        </button>
      </div>
    </div>
  );
};
