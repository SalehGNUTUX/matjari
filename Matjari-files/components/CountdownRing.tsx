/**
 * CountdownRing — مؤقت التراجع (v2.9.8)
 * دائرة تتلاشى (تنقص وتخفت تدريجياً) وبداخلها أرقام العد التنازلي.
 * كل رقم يظهر بحركة قصيرة ثم يحلّ محلّه الرقم التالي.
 */
import React, { useEffect, useState } from 'react';

interface Props {
  /** الثواني المتبقية */
  seconds: number;
  /** المدة الكاملة بالثواني */
  total: number;
  size?: number;
  color?: string;
  className?: string;
}

export const CountdownRing: React.FC<Props> = ({ seconds, total, size = 36, color = '#3b82f6', className = '' }) => {
  // أول إطار: دائرة كاملة، ثم تبدأ بالنقصان (لتظهر الحركة من البداية)
  const [armed, setArmed] = useState(false);
  useEffect(() => { const id = requestAnimationFrame(() => requestAnimationFrame(() => setArmed(true))); return () => cancelAnimationFrame(id); }, []);
  const stroke = Math.max(3, Math.round(size / 10));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  // نحسب الجزء المتبقي بعد الثانية الحالية ⇒ الدائرة تنقص بسلاسة طوال الثانية
  const frac = Math.max(0, Math.min(1, (armed ? seconds - 1 : seconds) / total));
  const fade = 0.35 + 0.65 * (seconds / total);
  return (
    <span className={`relative inline-flex items-center justify-center shrink-0 ${className}`} style={{ width: size, height: size }}>
      <style>{`@keyframes mtjCountPop{0%{transform:scale(1.5);opacity:0}35%{opacity:1}100%{transform:scale(1);opacity:1}}`}</style>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="opacity-15" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c}
          style={{ strokeDashoffset: c * (1 - frac), opacity: fade, transition: 'stroke-dashoffset 1s linear, opacity 1s linear' }} />
      </svg>
      <span key={seconds} className="relative font-black tabular-nums"
        style={{ fontSize: Math.round(size * 0.42), color, opacity: fade, animation: 'mtjCountPop .45s ease-out' }}>
        {seconds}
      </span>
    </span>
  );
};
