/**
 * PasswordDialog — v2.9.10: نوافذ التطبيق بدل نوافذ النظام (alert / confirm / prompt)
 * • Electron لا يدعم prompt() إطلاقاً (يعيد null بصمت ⇒ «إنشاء مجموعة» لم يكن يفعل شيئاً على لينكس).
 * • نوافذ النظام في WebView أندرويد وElectron بتصميم مختلف وأزرار إنجليزية (OK / CANCEL).
 * تُركَّب نفسها عند أول استدعاء — لا حاجة لوضعها في App. window.alert يُستبدل عند الإقلاع.
 */
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Lock, AlertTriangle, Info } from 'lucide-react';

type Kind = 'password' | 'confirm' | 'alert';
type Req = { kind: Kind; message: string; resolve: (v: any) => void; check?: (p: string) => boolean; danger?: boolean; ok?: string; no?: string; strict?: boolean };
let push: ((r: Req) => void) | null = null;
const queue: Req[] = [];

const Host: React.FC = () => {
  const [cur, setCur] = useState<Req | null>(null);
  const [val, setVal] = useState('');
  const [err, setErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const okBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    push = r => setCur(c => { if (c) { queue.push(r); return c; } return r; });
    if (queue.length) setCur(queue.shift()!);
    return () => { push = null; };
  }, []);
  useEffect(() => {
    if (!cur) return;
    setVal(''); setErr('');
    setTimeout(() => (cur.kind === 'password' ? input.current : okBtn.current)?.focus(), 50);
  }, [cur]);
  if (!cur) return null;
  const finish = (v: any) => { cur.resolve(v); setCur(queue.shift() || null); };
  const ok = () => {
    if (cur.kind !== 'password') return finish(true);
    if (cur.check && !cur.check(val)) { setErr('كلمة المرور خاطئة'); setVal(''); input.current?.focus(); return; }
    finish(val);
  };
  const cancel = () => finish(cur.kind === 'password' ? null : cur.kind === 'confirm' ? false : undefined);
  const lines = cur.message.split('\n').filter(l => l.trim());
  const warn = cur.danger || /⚠️|❌/.test(cur.message);
  const Icon = cur.kind === 'password' ? Lock : warn ? AlertTriangle : Info;
  return (
    <div className="fixed inset-0 z-[10000] bg-black/50 flex items-center justify-center p-4" dir="rtl"
      onMouseDown={e => { if (e.target === e.currentTarget && cur.kind !== 'alert' && !cur.strict) cancel(); }}
      onKeyDown={e => { if (e.key === 'Escape' && !cur.strict) cancel(); }}>
      <form onSubmit={e => { e.preventDefault(); ok(); }}
        className="bg-white dark:bg-[#1e293b] rounded-3xl p-6 w-full max-w-sm space-y-4 shadow-2xl dark:text-white border border-gray-100 dark:border-white/10">
        <div className="flex gap-3 items-start">
          <Icon size={20} className={`shrink-0 mt-0.5 ${cur.kind !== 'password' && warn ? 'text-orange-500' : 'text-primary'}`} />
          <div className="space-y-1 text-sm font-bold leading-relaxed">
            {lines.map((l, i) => <p key={i} className={i ? 'font-medium text-xs text-gray-600 dark:text-gray-300' : ''}>{l.replace(/^(🔒|⚠️|❌|✅)\s*/u, '')}</p>)}
          </div>
        </div>
        {cur.kind === 'password' && (
          <input ref={input} type="password" value={val} onChange={e => { setVal(e.target.value); setErr(''); }} autoComplete="current-password"
            className="w-full bg-gray-50 dark:bg-[#111827] rounded-xl px-3 py-3 text-sm font-bold dark:text-white outline-none focus:ring-2 focus:ring-primary" />
        )}
        {err && <p className="text-xs text-red-500 font-bold">{err}</p>}
        <div className={`grid gap-2 ${cur.kind === 'alert' ? 'grid-cols-1' : 'grid-cols-2'}`}>
          <button ref={okBtn} type="submit" className={`py-3 rounded-xl text-white text-xs font-black active:scale-95 ${cur.danger ? 'bg-red-500' : 'bg-primary'}`}>
            {cur.ok || (cur.kind === 'alert' ? 'حسناً' : 'تأكيد')}
          </button>
          {cur.kind !== 'alert' && (
            <button type="button" onClick={cancel} className="py-3 rounded-xl bg-gray-200 dark:bg-gray-700 dark:text-white text-xs font-black active:scale-95">{cur.no || 'إلغاء'}</button>
          )}
        </div>
      </form>
    </div>
  );
};

const ensureHost = () => {
  if (push || document.getElementById('matjari-dialog')) return;
  const el = document.createElement('div');
  el.id = 'matjari-dialog';
  document.body.appendChild(el);
  createRoot(el).render(<Host />);
};
const open = <T,>(r: Omit<Req, 'resolve'>): Promise<T> => new Promise(resolve => {
  const req = { ...r, resolve } as Req;
  ensureHost();
  if (push) push(req); else queue.push(req);
});

/** رسالة (بدل alert) */
export const showAlert = (message: string): Promise<void> => open({ kind: 'alert', message: String(message ?? '') });
/** تأكيد (بدل confirm) ⇒ true/false */
export const askConfirm = (message: string, danger = /⚠️|حذف|نهائي/.test(message)): Promise<boolean> => open({ kind: 'confirm', message, danger });
/** كلمة مرور ⇒ النص أو null عند الإلغاء (مع check: يعيد المحاولة داخل النافذة عند الخطأ) */
/** سؤال بزرّين مسمّيين؛ النقر خارج النافذة لا يختار شيئاً (strict) */
export const askChoice = (message: string, ok: string, no: string): Promise<boolean> => open({ kind: 'confirm', message, ok, no, strict: true });

export const askPassword = (message: string, check?: (p: string) => boolean): Promise<string | null> => open({ kind: 'password', message, check });

/** كلمة مرور المدير ⇒ true إن صحّت، false إن أُلغيت */
export const askAdminPassword = async (message = '🔒 كلمة مرور المدير:'): Promise<boolean> => {
  const v = (window as any).__matjariValidateAdminPass as ((p: string) => boolean) | undefined;
  const p = await askPassword(message, v ? (x => v(x)) : undefined);
  return p !== null && (!v || v(p));
};

/** إدارة المزامنة: المدير أو مشرف المزامنة (كلمة مرور المدير أو كلمة مرور المشرف المسجّل) */
export const askSyncManager = async (message = '🔒 كلمة مرور المدير أو مشرف المزامنة:'): Promise<boolean> => {
  const v = (window as any).__matjariValidateSyncPass as ((p: string) => boolean) | undefined;
  if (!v) return askAdminPassword(message);
  const p = await askPassword(message, x => v(x));
  return p !== null && v(p);
};
export const canManageSync = (): boolean => !!(window as any).__matjariCanManageSync?.();

/** يُستدعى مرة عند الإقلاع: alert() في كل التطبيق تظهر بتصميمه (لا تحجب التنفيذ) */
export const installAppDialogs = () => {
  window.alert = (m?: any) => { showAlert(String(m ?? '')); };
  document.addEventListener('keydown', onEnter);
};

/**
 * زر الإدخال (Enter) في كل الحقول: ينتقل للحقل التالي، وفي آخر حقل داخل نافذة يضغط زرّها الرئيسي
 * (تأكيد / حفظ / حذف). الحقول التي لها معالج لوحة مفاتيح خاص بها (الباركود، البحث، نوافذ كلمة المرور)
 * أو داخل <form> تُترك لسلوكها.
 */
const SKIP_TYPES = ['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color', 'hidden'];
const usable = (f: Element) => {
  const x = f as HTMLInputElement;
  return !x.disabled && !x.readOnly && x.offsetParent !== null && !SKIP_TYPES.includes(x.type);
};
const onEnter = (e: KeyboardEvent) => {
  if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.shiftKey || e.ctrlKey || e.altKey) return;
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || SKIP_TYPES.includes(el.type) || el.form) return;
  const pk = Object.keys(el).find(k => k.startsWith('__reactProps$'));
  const props = pk ? (el as any)[pk] : null;
  if (props && (props.onKeyDown || props.onKeyPress || props.onKeyUp)) return;
  const modal = el.closest('.fixed');
  const box = modal || el.closest('section') || el.parentElement?.parentElement?.parentElement;
  if (!box) return;
  const fields = Array.from(box.querySelectorAll('input, select')).filter(usable) as HTMLElement[];
  const i = fields.indexOf(el);
  if (i >= 0 && i < fields.length - 1) { e.preventDefault(); fields[i + 1].focus(); (fields[i + 1] as HTMLInputElement).select?.(); return; }
  if (!modal) return; // في الصفحات: لا ضغط تلقائي لأي زر
  const btn = (Array.from(modal.querySelectorAll('button')) as HTMLButtonElement[]).find(b =>
    !b.disabled && b.offsetParent !== null && /\bbg-(primary|red|emerald|green|blue|sky|orange)-?/.test(b.className) && !/\bbg-gray/.test(b.className));
  if (btn) { e.preventDefault(); btn.click(); }
};
