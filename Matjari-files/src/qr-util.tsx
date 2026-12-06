/**
 * توليد رمز QR كـ data URL (SVG) بدون عنصر ظاهر في الصفحة.
 * renderToStaticMarkup متزامن ويعمل في أي مكان (داخل useEffect أيضاً) —
 * بخلاف createRoot+flushSync الذي يُرجع SVG فارغاً حين يُستدعى أثناء دورة React.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QRCodeSVG } from 'qrcode.react';

export const qrSvgDataUrl = (
  value: string,
  size = 128,
  level: 'L' | 'M' | 'Q' | 'H' = 'H',
  includeMargin = true,
): string => {
  if (!value) return '';
  try {
    let svg = renderToStaticMarkup(<QRCodeSVG value={value} size={size} level={level} includeMargin={includeMargin} />);
    // بدون xmlns لا تُعرض صورة data:image/svg+xml
    if (svg && !/\sxmlns=/.test(svg)) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    if (!svg.startsWith('<svg')) return '';
    return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
  } catch {
    return '';
  }
};
