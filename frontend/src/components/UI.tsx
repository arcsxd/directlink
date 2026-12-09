import { useEffect, useRef, useState, type ButtonHTMLAttributes, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { IconBack } from './Icons.tsx';

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; icon?: ReactNode }) {
  const v: Record<Variant, string> = {
    primary: 'accent-gradient text-white shadow-[0_8px_24px_-8px_rgb(47_107_255/0.55)]',
    secondary: 'bg-surface-2 text-ink',
    ghost: 'bg-transparent text-ink-2 hover:bg-surface-2',
    danger: 'bg-bad/10 text-bad',
    success: 'bg-ok text-white',
  };
  const s = { sm: 'h-9 px-3.5 text-[14px] rounded-xl gap-1.5', md: 'h-11 px-4 text-[15px] rounded-2xl gap-2', lg: 'h-14 px-5 text-[17px] rounded-[18px] gap-2.5' }[size];
  return (
    <button {...rest} className={cx('press inline-flex items-center justify-center font-semibold disabled:opacity-40 disabled:pointer-events-none', v[variant], s, className)}>
      {icon}
      {children}
    </button>
  );
}

export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cx('rounded-[var(--radius-card)] bg-surface border border-line/70 dark:border-line', className)}>
      {children}
    </div>
  );
}

export function Header({ title, onBack, right }: { title: ReactNode; onBack?: () => void; right?: ReactNode }) {
  return (
    <header className="safe-top sticky top-0 z-20 bg-canvas/85 backdrop-blur-xl">
      <div className="flex h-12 items-center gap-2 px-3">
        {onBack ? (
          <button onClick={onBack} className="press -ml-1 flex h-10 w-10 items-center justify-center rounded-full text-accent" aria-label="Voltar">
            <IconBack size={26} />
          </button>
        ) : (
          <span className="w-2" />
        )}
        <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight">{title}</h1>
        {right}
      </div>
    </header>
  );
}

export function ProgressBar({ value, live, tone = 'accent' }: { value: number; live?: boolean; tone?: 'accent' | 'ok' | 'bad' | 'muted' }) {
  const pct = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0)) * 100;
  const bg = { accent: 'accent-gradient', ok: 'bg-ok', bad: 'bg-bad', muted: 'bg-ink-3' }[tone];
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cx('h-full rounded-full transition-[width] duration-500 ease-[var(--ease-ios)]', bg)} style={{ width: `${pct}%` }}>
        {live && <div className="progress-live h-full w-full" />}
      </div>
    </div>
  );
}

export function Pill({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'muted' | 'accent'; children: ReactNode }) {
  const t = {
    ok: 'bg-ok/12 text-ok',
    warn: 'bg-warn/15 text-[#b77400] dark:text-warn',
    bad: 'bg-bad/12 text-bad',
    muted: 'bg-surface-2 text-ink-2',
    accent: 'bg-accent/12 text-accent',
  }[tone];
  return <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold', t)}>{children}</span>;
}

export function Dot({ tone }: { tone: 'ok' | 'warn' | 'bad' | 'muted' }) {
  const c = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', muted: 'bg-ink-3' }[tone];
  return <span className={cx('inline-block h-2 w-2 rounded-full', c)} />;
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-2 mt-6 flex items-center justify-between px-1">
      <h2 className="text-[13px] font-semibold uppercase tracking-wide text-ink-3">{children}</h2>
      {right}
    </div>
  );
}

const SHEET_EXIT_MS = 280;

/**
 * Bottom sheet: slides in/out, and can be dragged down by its handle/title to
 * close. Keeps rendering its last content while the exit animation runs.
 */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title?: string; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const [drag, setDrag] = useState(0);
  const last = useRef<{ title?: string; children: ReactNode }>({ title, children });
  const start = useRef<{ y: number; t: number } | null>(null);
  if (open) last.current = { title, children };

  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      setDrag(0);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    const t = setTimeout(() => {
      setMounted(false);
      setClosing(false);
      setDrag(0);
    }, SHEET_EXIT_MS);
    return () => clearTimeout(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!mounted) return null;

  const onDown = (e: ReactPointerEvent) => {
    start.current = { y: e.clientY, t: performance.now() };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    if (start.current) setDrag(Math.max(0, e.clientY - start.current.y));
  };
  const onUp = (e: ReactPointerEvent) => {
    if (!start.current) return;
    const dy = e.clientY - start.current.y;
    const v = dy / Math.max(1, performance.now() - start.current.t); // px/ms
    start.current = null;
    if (dy > 110 || (dy > 30 && v > 0.6)) onClose();
    else setDrag(0);
  };

  const dragging = start.current !== null && drag > 0;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true">
      <div
        className={cx('absolute inset-0 bg-black/40 backdrop-blur-[2px]', closing ? 'fade-out' : 'fade-in')}
        style={drag ? { opacity: Math.max(0.2, 1 - drag / 400) } : undefined}
        onClick={onClose}
      />
      <div
        className={cx('safe-bottom relative w-full max-w-md rounded-t-[28px] bg-surface p-5 shadow-2xl sm:rounded-[28px]', closing ? 'sheet-out' : 'sheet-in')}
        style={drag ? { transform: `translateY(${drag}px)`, transition: dragging ? 'none' : undefined } : undefined}
      >
        <div className="-mx-5 -mt-5 cursor-grab touch-none px-5 pt-3 pb-1" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <div className="mx-auto mb-4 h-1.5 w-10 rounded-full bg-line sm:hidden" />
          {last.current.title && <h3 className="mb-3 text-[19px] font-semibold tracking-tight">{last.current.title}</h3>}
        </div>
        {last.current.children}
      </div>
    </div>
  );
}

/** iOS-style segmented control with a sliding selection indicator. */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; icon?: ReactNode; testId?: string }[];
  size?: 'sm' | 'md';
}) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  const n = options.length;
  return (
    <div className={cx('relative grid bg-surface-2', size === 'md' ? 'rounded-2xl p-1' : 'rounded-xl p-0.5')} style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }} role="tablist">
      <span
        aria-hidden
        className={cx('seg-indicator absolute bg-surface shadow-sm', size === 'md' ? 'inset-y-1 left-1 rounded-xl' : 'inset-y-0.5 left-0.5 rounded-[10px]')}
        style={{ width: `calc((100% - ${size === 'md' ? 8 : 4}px) / ${n})`, transform: `translateX(${idx * 100}%)` }}
      />
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
          data-testid={o.testId}
          className={cx(
            'relative z-10 flex items-center justify-center gap-1.5 font-semibold transition-colors duration-300',
            size === 'md' ? 'h-10 rounded-xl text-[14px]' : 'rounded-[10px] px-3 py-1.5 text-[13px]',
            o.value === value ? 'text-ink' : 'text-ink-2',
          )}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ icon, title, text }: { icon: ReactNode; title: string; text?: string }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-ink-3">{icon}</div>
      <p className="font-semibold">{title}</p>
      {text && <p className="mt-1 max-w-xs text-[14px] text-ink-2">{text}</p>}
    </div>
  );
}
