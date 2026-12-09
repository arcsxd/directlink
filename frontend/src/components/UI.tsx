import type { ButtonHTMLAttributes, ReactNode } from 'react';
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
      <div className={cx('h-full rounded-full transition-[width] duration-300 ease-out', bg)} style={{ width: `${pct}%` }}>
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

export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title?: string; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div className="rise safe-bottom relative w-full max-w-md rounded-t-[28px] bg-surface p-5 sm:rounded-[28px]">
        <div className="mx-auto mb-4 h-1.5 w-10 rounded-full bg-line sm:hidden" />
        {title && <h3 className="mb-3 text-[19px] font-semibold tracking-tight">{title}</h3>}
        {children}
      </div>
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
