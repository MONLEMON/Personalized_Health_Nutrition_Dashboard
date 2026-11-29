import type { EnergySummary, MacroBreakdown } from '@health-dash/shared';
import { Flame, PieChart, Sparkles } from 'lucide-react';
import { BentoCard } from './BentoCard';
import { useTheme } from '../contexts/ThemeContext';

export interface MacroRingsCardProps {
  energy: EnergySummary;
  macros: MacroBreakdown;
  onOpenMealRecommender?: () => void;
}

interface RadialRingProps {
  size: number;
  strokeWidth: number;
  percentage: number;
  color: string;
  trackColor?: string;
}

function RadialRing({
  size,
  strokeWidth,
  percentage,
  color,
  trackColor = 'rgba(255,255,255,0.07)',
}: RadialRingProps) {
  const center = size / 2;
  const radius = center - strokeWidth / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percentage));
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={trackColor}
        strokeWidth={strokeWidth}
      />
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        className="transition-[stroke-dashoffset] duration-700 ease-out"
      />
    </svg>
  );
}

interface MacroItemConfig {
  key: 'protein' | 'carbs' | 'fat';
  label: string;
  color: string;
  lightColor: string;
  badgeBg: string;
}

const MACRO_CONFIGS: MacroItemConfig[] = [
  {
    key: 'protein',
    label: 'Protein',
    color: '#2EE6A6',
    lightColor: '#059669',
    badgeBg: 'bg-[#059669]/10 text-[#059669] dark:bg-[#2EE6A6]/10 dark:text-[#2EE6A6]',
  },
  {
    key: 'carbs',
    label: 'Carbs',
    color: '#38BDF8',
    lightColor: '#0284C7',
    badgeBg: 'bg-[#0284C7]/10 text-[#0284C7] dark:bg-[#38BDF8]/10 dark:text-[#38BDF8]',
  },
  {
    key: 'fat',
    label: 'Fat',
    color: '#FBBF24',
    lightColor: '#D97706',
    badgeBg: 'bg-[#D97706]/10 text-[#B45309] dark:bg-[#FBBF24]/10 dark:text-[#FBBF24]',
  },
];

export function MacroRingsCard({
  energy,
  macros,
  onOpenMealRecommender,
}: MacroRingsCardProps) {
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === 'light';
  const trackColor = isLight ? 'rgba(15,23,42,0.09)' : 'rgba(255,255,255,0.07)';
  const isOverCalories = energy.remainingCalories < 0;
  const calorieRingColor = isOverCalories
    ? isLight
      ? '#E11D48'
      : '#FF5C6C'
    : isLight
      ? '#059669'
      : '#2EE6A6';
  const multiplierApprox =
    energy.bmr > 0 ? (energy.baselineTdee / energy.bmr).toFixed(2) : '1.35';

  return (
    <BentoCard
      title="Energy & Macro Rings"
      subtitle="Real-time target synced to Dynamic TDEE"
      icon={<PieChart className="h-4 w-4 text-[#059669] dark:text-[#2EE6A6]" />}
      headerRight={
        <span className="tabular-nums inline-flex max-w-full items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100/80 px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 sm:px-3">
          <Flame className="h-3.5 w-3.5 shrink-0 text-[#D97706] dark:text-[#FFB020]" />
          {energy.intakePercentage}% intake
        </span>
      }
      accentGlow="sky"
      className="h-full"
    >
      <div className="flex min-w-0 flex-col gap-5 sm:flex-row sm:items-center sm:gap-6">
        {/* Hero Calories Remaining Ring */}
        <div className="flex min-w-0 flex-col items-center justify-center rounded-2xl border border-slate-200/80 bg-slate-50/90 p-4 dark:border-white/5 dark:bg-[#0F131C]/80 sm:w-[240px] sm:shrink-0 sm:p-5">
          <div className="relative flex items-center justify-center">
            <RadialRing
              size={156}
              strokeWidth={12}
              percentage={energy.intakePercentage}
              color={calorieRingColor}
              trackColor={trackColor}
            />
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {isOverCalories ? 'Over Target' : 'Remaining'}
              </span>
              <span
                className={`tabular-nums mt-0.5 text-3xl font-bold tracking-tight ${
                  isOverCalories
                    ? 'text-[#E11D48] dark:text-[#FF5C6C]'
                    : 'text-slate-900 dark:text-white'
                }`}
              >
                {Math.abs(energy.remainingCalories).toLocaleString()}
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">kcal</span>
            </div>
          </div>

          <div className="mt-4 w-full space-y-1.5 border-t border-slate-200/80 pt-3 text-xs dark:border-white/5">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
              <span className="text-slate-500 dark:text-slate-400">Consumed / Target</span>
              <span className="tabular-nums font-semibold text-slate-900 dark:text-white">
                {energy.consumedCalories.toLocaleString()} / {energy.targetCalories.toLocaleString()}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              <span>{energy.tdeeMode === 'FIXED_STATIC' ? 'Static TDEE' : 'Dynamic TDEE'}</span>
              <span className="tabular-nums text-slate-700 dark:text-slate-300">
                {energy.tdeeMode === 'FIXED_STATIC' ? (
                  <>
                    {energy.bmr} × {multiplierApprox} (Fixed) ={' '}
                    <strong className="text-slate-900 dark:text-white">{energy.dynamicTdee}</strong>
                  </>
                ) : (
                  <>
                    {energy.bmr} × {multiplierApprox} +{' '}
                    {energy.effectiveActiveCalories ?? energy.activeCalories} ={' '}
                    <strong className="text-slate-900 dark:text-white">{energy.dynamicTdee}</strong>
                  </>
                )}
              </span>
            </div>
          </div>

          {onOpenMealRecommender ? (
            <button
              type="button"
              onClick={onOpenMealRecommender}
              className="mt-3 flex min-h-[40px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[#059669]/35 bg-gradient-to-r from-[#059669]/12 to-[#0284C7]/12 px-3 py-2 text-xs font-semibold text-[#059669] transition hover:border-[#059669]/60 hover:brightness-105 active:scale-[0.99] dark:border-[#2EE6A6]/35 dark:from-[#2EE6A6]/15 dark:to-[#38BDF8]/15 dark:text-[#2EE6A6] dark:hover:border-[#2EE6A6]/60 dark:hover:brightness-110"
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>มื้อต่อไปกินอะไรดี?</span>
            </button>
          ) : null}
        </div>

        {/* 3 Macro Radial Rings */}
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
          {MACRO_CONFIGS.map((cfg) => {
            const item = macros[cfg.key];
            const overGrams = item.remaining < 0;

            return (
              <div
                key={cfg.key}
                className="flex min-w-0 flex-row items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-slate-50/90 p-3.5 dark:border-white/5 dark:bg-[#0F131C]/75 sm:flex-col sm:justify-center sm:p-4 sm:text-center lg:flex-row lg:justify-between lg:text-left xl:flex-col xl:justify-center xl:text-center"
              >
                <div className="relative flex shrink-0 items-center justify-center">
                  <RadialRing
                    size={80}
                    strokeWidth={8}
                    percentage={item.percentage}
                    color={isLight ? cfg.lightColor : cfg.color}
                    trackColor={trackColor}
                  />
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span className="tabular-nums text-sm font-bold text-slate-900 dark:text-white sm:text-base">
                      {item.percentage}%
                    </span>
                  </div>
                </div>

                <div className="min-w-0 flex-1 space-y-1 text-right sm:flex-none sm:text-center lg:text-left xl:text-center">
                  <div className="flex items-center justify-end gap-1.5 sm:justify-center lg:justify-start xl:justify-center">
                    <span
                      className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${cfg.badgeBg}`}
                    >
                      {cfg.label}
                    </span>
                  </div>
                  <div className="tabular-nums text-sm font-semibold text-slate-900 dark:text-white">
                    {Math.round(item.consumed)}g{' '}
                    <span className="font-normal text-slate-500">/ {Math.round(item.target)}g</span>
                  </div>
                  <div
                    className={`tabular-nums text-xs ${
                      overGrams
                        ? 'text-[#E11D48] dark:text-[#FF5C6C]'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {overGrams
                      ? `${Math.abs(Math.round(item.remaining))}g over`
                      : `${Math.round(item.remaining)}g left`}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </BentoCard>
  );
}
