/**
 * توليد رمز QR كـ data URL (SVG) بدون الحاجة لعنصر ظاهر في الصفحة.
 * يُستدعى من useEffect أو من معالج حدث — ليس أثناء render.
 */
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { QRCodeSVG } from 'qrcode.react';

export const qrSvgDataUrl = (
  value: string,
  size = 128,
  level: 'L' | 'M' | 'Q' | 'H' = 'H',
  includeMargin = true,
): string => {
  if (!value) return '';
  try {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => root.render(<QRCodeSVG value={value} size={size} level={level} includeMargin={includeMargin} />));
    let svg = host.innerHTML;
    // innerHTML لعنصر SVG داخل HTML لا يتضمّن xmlns — وبدونه لا تُعرض الصورة (data:image/svg+xml)
    if (svg && !/\sxmlns=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    root.unmount();
    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
  } catch {
    return '';
  }
};
