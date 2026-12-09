import { brand } from '../config/brand.ts';

/** Brand mark: two linked nodes with a direct path between them. Colors from config/brand.ts. */
export function LogoMark({ size = 40 }: { size?: number }) {
  const id = 'dl-grad';
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={brand.colors.accent} />
          <stop offset="1" stopColor={brand.colors.accentAlt} />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill={`url(#${id})`} />
      <path d="M20 40 L44 24" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" />
      <path d="M36 22.5 L45 23.5 L42.5 32" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="19" cy="41" r="6.5" fill="#fff" />
      <circle cx="19" cy="41" r="2.6" fill={brand.colors.accent} />
    </svg>
  );
}

export function Logo({ size = 40 }: { size?: number }) {
  return (
    <div className="flex items-center gap-2.5">
      <LogoMark size={size} />
      <span className="font-display text-[22px] font-bold tracking-tight">{brand.name}</span>
    </div>
  );
}
