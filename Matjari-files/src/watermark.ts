/**
 * Watermark generator — v2.9.7
 * يُدرج علامة "نسخة تجريبية - TRIAL" مائلة بشفافية 15٪ على المستندات المطبوعة.
 */

import { computeLicenseState, shouldWatermark } from './edition-guard';

export interface WatermarkOptions {
  text?: string;
  opacity?: number;
  fontSize?: string;
  rotation?: number;
}

/**
 * يُرجع HTML للعلامة المائية لإدراجه في body المستند.
 * يُرجع سلسلة فارغة إن لم تكن النسخة تستحق علامة (FOSS / Licensed).
 */
export const getWatermarkHTML = (invoicesCount: number, opts: WatermarkOptions = {}): string => {
  const state = computeLicenseState(invoicesCount);
  if (!shouldWatermark(state)) return '';

  const text = opts.text || 'نسخة تجريبية - TRIAL';
  const opacity = opts.opacity ?? 0.15;
  const fontSize = opts.fontSize || '7vw';
  const rotation = opts.rotation ?? -35;

  return `<div style="
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 9999;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4vh;
  ">
    ${Array.from({ length: 6 }).map(() => `
      <div style="
        font-size: ${fontSize};
        font-weight: 900;
        color: #dc2626;
        opacity: ${opacity};
        transform: rotate(${rotation}deg);
        white-space: nowrap;
        font-family: 'Tahoma', sans-serif;
        text-shadow: 0 0 1mm rgba(0,0,0,0.05);
        letter-spacing: 0.5vw;
      ">${text}</div>
    `).join('')}
  </div>`;
};

/** هل النسخة الحالية في وضع التجريب؟ (مختصر) */
export const isWatermarkActive = (invoicesCount: number): boolean => {
  return shouldWatermark(computeLicenseState(invoicesCount));
};
