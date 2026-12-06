/**
 * EditionBadge — شارة تظهر في الإعدادات لبيان النسخة الحالية
 */

import React from 'react';
import { Heart, Lock, CheckCircle2, AlertTriangle, Clock } from 'lucide-react';
import { LicenseState } from '../src/edition-guard';

interface Props {
  state: LicenseState;
  onActivate?: () => void;
  onDeactivate?: () => void;
}

export const EditionBadge: React.FC<Props> = ({ state, onActivate, onDeactivate }) => {
  const renderContent = () => {
    switch (state.status) {
      case 'foss':
        return (
          <>
            <Heart className="text-pink-500" size={24}/>
            <div className="flex-1">
              <p className="font-black text-sm text-gray-800 dark:text-white">النسخة الحرة (FOSS)</p>
              <p className="text-[10px] text-gray-500">مفتوحة المصدر — GPL v3 — بلا قيود</p>
            </div>
            <span className="text-[10px] bg-pink-100 dark:bg-pink-900/30 text-pink-600 dark:text-pink-300 px-2 py-1 rounded-full font-bold">FOSS</span>
          </>
        );

      case 'licensed':
        return (
          <>
            <CheckCircle2 className="text-green-500" size={24}/>
            <div className="flex-1">
              <p className="font-black text-sm text-gray-800 dark:text-white">النسخة التجارية — مُفعَّلة</p>
              {state.licenseEmail && <p className="text-[10px] text-gray-500" dir="ltr">{state.licenseEmail}</p>}
              <p className="text-[10px] text-gray-500">
                {state.licenseExpiresAt
                  ? `صالح حتى: ${state.licenseExpiresAt.toLocaleDateString('ar-MA')}`
                  : 'ترخيص مدى الحياة ✓'}
              </p>
            </div>
            <span className="text-[10px] bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-300 px-2 py-1 rounded-full font-bold">LICENSED</span>
            {onDeactivate && (
              <button onClick={onDeactivate}
                className="text-[10px] text-red-500 hover:underline">
                إلغاء التفعيل
              </button>
            )}
          </>
        );

      case 'trial':
        return (
          <>
            <Clock className="text-blue-500" size={24}/>
            <div className="flex-1">
              <p className="font-black text-sm text-gray-800 dark:text-white">النسخة التجارية — تجريبية</p>
              <p className="text-[10px] text-gray-500">
                متبقّي {state.trialDaysRemaining} يوم • {state.trialInvoicesRemaining} فاتورة
              </p>
            </div>
            <span className="text-[10px] bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-300 px-2 py-1 rounded-full font-bold">TRIAL</span>
            {onActivate && (
              <button onClick={onActivate}
                className="text-xs bg-primary text-white px-3 py-1.5 rounded-lg font-bold">
                تفعيل
              </button>
            )}
          </>
        );

      case 'expired':
      case 'over-limit':
        return (
          <>
            <AlertTriangle className="text-red-500" size={24}/>
            <div className="flex-1">
              <p className="font-black text-sm text-red-600">
                {state.status === 'expired' ? 'انتهت المدة التجريبية' : 'تجاوزت سقف الفواتير'}
              </p>
              <p className="text-[10px] text-gray-500">يلزم تفعيل ترخيص للمتابعة</p>
            </div>
            <span className="text-[10px] bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-300 px-2 py-1 rounded-full font-bold">BLOCKED</span>
            {onActivate && (
              <button onClick={onActivate}
                className="text-xs bg-red-500 text-white px-3 py-1.5 rounded-lg font-bold">
                تفعيل
              </button>
            )}
          </>
        );

      default:
        return null;
    }
  };

  const borderClass = {
    foss: 'border-pink-300 bg-pink-50/30',
    licensed: 'border-green-300 bg-green-50/30',
    trial: 'border-blue-300 bg-blue-50/30',
    expired: 'border-red-300 bg-red-50/30',
    'over-limit': 'border-red-300 bg-red-50/30',
  }[state.status];

  return (
    <div className={`flex items-center gap-3 p-3 rounded-2xl border-2 ${borderClass} dark:bg-gray-800/50`}>
      {renderContent()}
    </div>
  );
};
