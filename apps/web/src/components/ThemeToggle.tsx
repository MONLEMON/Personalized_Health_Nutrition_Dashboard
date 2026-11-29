import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type ThemePreference } from '../contexts/ThemeContext';

export interface ThemeToggleProps {
  className?: string;
  showLabel?: boolean;
}

export function ThemeToggle({ className = '', showLabel = false }: ThemeToggleProps) {
  const { theme, resolvedTheme, toggleTheme } = useTheme();
  const isLight = resolvedTheme === 'light';
  const nextLabel = isLight ? 'dark' : 'light';
  const ariaLabel =
    theme === 'system'
      ? `Theme is System (${resolvedTheme}). Switch to ${nextLabel} mode`
      : `Switch to ${nextLabel} mode`;

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={ariaLabel}
      title={ariaLabel}
      className={`inline-flex min-h-[36px] min-w-[36px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-slate-200/90 bg-white/95 px-2.5 text-xs font-medium text-slate-700 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 active:scale-[0.97] dark:border-white/10 dark:bg-[#141720] dark:text-slate-200 dark:shadow-none dark:hover:border-white/20 dark:hover:bg-white/[0.08] dark:hover:text-white sm:min-h-[38px] sm:min-w-[38px] ${className}`}
    >
      {isLight ? (
        <Moon className="h-4 w-4 shrink-0 text-slate-700" aria-hidden="true" />
      ) : (
        <Sun className="h-4 w-4 shrink-0 text-[#FBBF24]" aria-hidden="true" />
      )}
      {showLabel ? (
        <span className="truncate">{isLight ? 'Dark' : 'Light'}</span>
      ) : null}
    </button>
  );
}

const THEME_OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  icon: typeof Sun;
}> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
];

export interface ThemeModeSelectorProps {
  className?: string;
}

export function ThemeModeSelector({ className = '' }: ThemeModeSelectorProps) {
  const { theme, setTheme } = useTheme();

  return (
    <div
      role="radiogroup"
      aria-label="Appearance theme"
      className={`grid min-w-0 grid-cols-3 gap-1 rounded-xl border border-slate-200/90 bg-slate-100/90 p-1 dark:border-white/10 dark:bg-[#0A0C10]/85 ${className}`}
    >
      {THEME_OPTIONS.map((option) => {
        const Icon = option.icon;
        const active = theme === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setTheme(option.value)}
            className={`inline-flex min-h-[38px] min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-semibold transition sm:min-h-[40px] ${
              active
                ? 'border-[#059669]/35 bg-white text-[#059669] shadow-sm dark:border-[#2EE6A6]/50 dark:bg-[#2EE6A6]/15 dark:text-[#2EE6A6] dark:shadow-none'
                : 'border-transparent bg-transparent text-slate-600 hover:bg-white/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-slate-200'
            }`}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
