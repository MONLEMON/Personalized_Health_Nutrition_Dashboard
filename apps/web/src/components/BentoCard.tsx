import type { ReactNode } from 'react';

export interface BentoCardProps {
  title?: string;
  subtitle?: string;
  icon?: ReactNode;
  headerRight?: ReactNode;
  className?: string;
  bodyClassName?: string;
  accentGlow?: 'mint' | 'amber' | 'coral' | 'sky' | 'none';
  children: ReactNode;
}

const GLOW_CLASSES: Record<NonNullable<BentoCardProps['accentGlow']>, string> = {
  mint: 'from-[#059669]/[0.06] dark:from-[#2EE6A6]/12 via-transparent to-transparent',
  amber: 'from-[#D97706]/[0.06] dark:from-[#FFB020]/12 via-transparent to-transparent',
  coral: 'from-[#E11D48]/[0.06] dark:from-[#FF5C6C]/14 via-transparent to-transparent',
  sky: 'from-[#0284C7]/[0.06] dark:from-[#38BDF8]/12 via-transparent to-transparent',
  none: 'from-slate-900/[0.015] dark:from-white/[0.02] via-transparent to-transparent',
};

export function BentoCard({
  title,
  subtitle,
  icon,
  headerRight,
  className = '',
  bodyClassName = '',
  accentGlow = 'none',
  children,
}: BentoCardProps) {
  const hasHeader = Boolean(title || subtitle || icon || headerRight);

  return (
    <section
      className={`relative overflow-hidden rounded-3xl border border-slate-200/80 bg-white p-4 shadow-[0_14px_34px_-18px_rgba(15,23,42,0.12)] dark:border-white/5 dark:bg-[#141720] dark:shadow-[0_24px_48px_-24px_rgba(0,0,0,0.9)] sm:p-6 ${className}`}
    >
      {/* Subtle Apple-native top surface highlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-slate-900/10 to-transparent dark:via-white/15"
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${GLOW_CLASSES[accentGlow]}`}
      />

      <div className={`relative z-10 flex h-full min-w-0 flex-col ${bodyClassName}`}>
        {hasHeader && (
          <header className="mb-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-2.5">
            <div className="flex min-w-0 flex-1 basis-[170px] items-center gap-2.5 sm:basis-0">
              {icon && (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl border border-slate-200/90 bg-slate-100/80 text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200">
                  {icon}
                </div>
              )}
              <div className="min-w-0 flex-1">
                {title && (
                  <h2 className="line-clamp-2 text-[15px] font-semibold leading-snug tracking-tight text-slate-900 dark:text-white sm:truncate">
                    {title}
                  </h2>
                )}
                {subtitle && (
                  <p className="line-clamp-2 text-xs text-slate-500 dark:text-slate-400 sm:truncate">
                    {subtitle}
                  </p>
                )}
              </div>
            </div>
            {headerRight && (
              <div className="min-w-0 max-w-full shrink-0 has-[.w-full]:w-full sm:has-[.w-full]:w-auto">
                {headerRight}
              </div>
            )}
          </header>
        )}

        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </section>
  );
}
