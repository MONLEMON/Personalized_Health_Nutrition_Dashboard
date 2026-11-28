import { useCallback, useEffect, useState } from 'react';
import type {
  CreateNutritionLogInput,
  CreateSavedMealInput,
  EnergySummary,
  GoalType,
  MacroBreakdown,
  MealRecommendationContext,
  MealRecommendationItemDTO,
  MealRecommendationResponseDTO,
} from '@health-dash/shared';
import {
  Check,
  Flame,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { ApiError, fetchMealRecommendations } from '../lib/api';

export interface MealRecommenderModalProps {
  isOpen: boolean;
  energy: EnergySummary;
  macros: MacroBreakdown;
  goalType: GoalType;
  isDemoFallback: boolean;
  onClose: () => void;
  onLogMeal: (input: CreateNutritionLogInput) => Promise<void>;
  onSaveAsFavorite?: (input: CreateSavedMealInput) => Promise<unknown>;
}

const CONTEXT_OPTIONS: Array<{ value: MealRecommendationContext; label: string }> = [
  { value: 'ANY', label: 'All Options' },
  { value: 'THAI_STREET', label: 'ร้านตามสั่ง' },
  { value: 'CONVENIENCE_STORE', label: '7-Eleven' },
  { value: 'HOME_COOKED', label: 'ทำกินเอง' },
  { value: 'HIGH_PROTEIN_SNACK', label: 'โปรตีนเบาๆ' },
];

function buildFallbackRecommendations(
  energy: EnergySummary,
  macros: MacroBreakdown,
  context: MealRecommendationContext,
): MealRecommendationResponseDTO {
  const remCal = Math.round(energy.remainingCalories);
  const remP = Math.round(macros.protein.remaining * 10) / 10;
  const remC = Math.round(macros.carbs.remaining * 10) / 10;
  const remF = Math.round(macros.fat.remaining * 10) / 10;

  const presets: Array<
    MealRecommendationItemDTO & { ctx: Exclude<MealRecommendationContext, 'ANY'> }
  > = [
    {
      ctx: 'THAI_STREET',
      name: 'ข้าวกะเพราอกไก่ไม่ใส่น้ำมัน + ไข่ต้ม',
      subtitle: 'อกไก่ลีน 120g + ข้าว 1 ทัพพี + ไข่ต้ม 1 ฟอง',
      portionDesc: '1 กล่อง',
      sourceHint: 'ร้านตามสั่ง',
      calories: 385,
      proteinG: 37,
      carbsG: 39,
      fatG: 8,
      matchScore: 95,
      reason: 'โปรตีนสูง คุมไขมันได้ดี เหมาะสำหรับปิดยอดมื้อหลัก',
      mealType: 'dinner',
    },
    {
      ctx: 'CONVENIENCE_STORE',
      name: 'อกไก่นุ่มพริกไทยดำ 7-Eleven + ไข่ต้ม CP 2 ฟอง',
      subtitle: 'ซื้อง่าย โปรตีนแน่น 36g ในงบแคลเบา',
      portionDesc: 'อกไก่ 1 ซอง + ไข่ต้ม 2 ฟอง',
      sourceHint: '7-Eleven',
      calories: 255,
      proteinG: 36,
      carbsG: 2,
      fatG: 11,
      matchScore: 93,
      reason: 'โปรตีนคุ้มมากต่อแคลอรี่ เหลือพื้นที่ให้คาร์บได้อีก',
      mealType: 'lunch',
    },
    {
      ctx: 'HOME_COOKED',
      name: 'อกไก่หม้อทอด + ข้าวสวย + บรอกโคลี',
      subtitle: 'คุมน้ำมัน 100% ได้โปรตีนเต็มที่',
      portionDesc: 'อกไก่สุก 150g + ข้าว 150g',
      sourceHint: 'ทำกินเอง',
      calories: 455,
      proteinG: 49,
      carbsG: 46,
      fatG: 6,
      matchScore: 92,
      reason: 'เติมโปรตีนเกือบ 50g ในมื้อเดียว ไขมันต่ำมาก',
      mealType: 'dinner',
    },
    {
      ctx: 'HIGH_PROTEIN_SNACK',
      name: 'Whey Isolate 1 สกู๊ป ชงน้ำเย็น',
      subtitle: 'โปรตีน 26g ย่อยไว ไขมันต่ำสุด',
      portionDesc: '1 สกู๊ป (30g)',
      sourceHint: 'ของว่างโปรตีนสูง',
      calories: 115,
      proteinG: 26,
      carbsG: 1.5,
      fatG: 0.5,
      matchScore: 91,
      reason: 'ปิดยอดโปรตีนตอนแคลเหลือจำกัดได้ดีที่สุด',
      mealType: 'snack',
    },
  ];

  const suggestions =
    context === 'ANY' ? presets : presets.filter((p) => p.ctx === context);

  return {
    remainingBefore: {
      calories: remCal,
      proteinG: remP,
      carbsG: remC,
      fatG: remF,
    },
    context,
    coachTip:
      remCal <= 0
        ? `วันนี้เกินเป้าอยู่ ${Math.abs(remCal)} kcal แนะนำเน้นโปรตีนแคลต่ำหากยังหิว`
        : `เหลือโควต้าอีก ${remCal} kcal · โปรตีน ${Math.max(0, Math.round(remP))}g — เลือกเมนูที่ลงล็อกด้านล่างได้เลย`,
    source: 'FALLBACK',
    suggestions,
  };
}

export function MealRecommenderModal({
  isOpen,
  energy,
  macros,
  goalType,
  isDemoFallback,
  onClose,
  onLogMeal,
  onSaveAsFavorite,
}: MealRecommenderModalProps) {
  const [context, setContext] = useState<MealRecommendationContext>('ANY');
  const [preferenceNote, setPreferenceNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<MealRecommendationResponseDTO | null>(null);
  const [loggingIdx, setLoggingIdx] = useState<number | null>(null);
  const [loggedKeys, setLoggedKeys] = useState<Set<string>>(new Set());
  const [savingFavIdx, setSavingFavIdx] = useState<number | null>(null);
  const [savedFavKeys, setSavedFavKeys] = useState<Set<string>>(new Set());

  const loadRecommendations = useCallback(
    async (
      targetContext: MealRecommendationContext,
      excludeNames?: string[],
    ) => {
      setError(null);
      if (isDemoFallback) {
        setData(buildFallbackRecommendations(energy, macros, targetContext));
        return;
      }

      setLoading(true);
      try {
        const res = await fetchMealRecommendations({
          context: targetContext,
          preferenceNote: preferenceNote.trim() || undefined,
          excludeNames,
        });
        setData(res);
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Failed to generate meal suggestions';
        setError(msg);
        setData(buildFallbackRecommendations(energy, macros, targetContext));
      } finally {
        setLoading(false);
      }
    },
    [energy, isDemoFallback, macros, preferenceNote],
  );

  useEffect(() => {
    if (isOpen) {
      setLoggedKeys(new Set());
      setSavedFavKeys(new Set());
      void loadRecommendations(context);
    }
    // Load when opening modal only; context pills trigger explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  const remCal = Math.round(energy.remainingCalories);
  const remP = Math.round(macros.protein.remaining);
  const remC = Math.round(macros.carbs.remaining);
  const remF = Math.round(macros.fat.remaining);

  const handleSelectContext = (nextCtx: MealRecommendationContext) => {
    setContext(nextCtx);
    void loadRecommendations(nextCtx);
  };

  const handleLogSuggestion = async (
    item: MealRecommendationItemDTO,
    idx: number,
  ) => {
    setLoggingIdx(idx);
    setError(null);
    try {
      await onLogMeal({
        itemName: `${item.name} (${item.portionDesc})`.slice(0, 120),
        mealType: item.mealType,
        calories: item.calories,
        proteinG: item.proteinG,
        carbsG: item.carbsG,
        fatG: item.fatG,
      });
      setLoggedKeys((prev) => new Set(prev).add(item.name));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log meal');
    } finally {
      setLoggingIdx(null);
    }
  };

  const handleSaveFavorite = async (
    item: MealRecommendationItemDTO,
    idx: number,
  ) => {
    if (!onSaveAsFavorite) return;
    setSavingFavIdx(idx);
    try {
      await onSaveAsFavorite({
        name: item.name,
        defaultMealType: item.mealType,
        calories: item.calories,
        proteinG: item.proteinG,
        carbsG: item.carbsG,
        fatG: item.fatG,
        servingNote: item.portionDesc,
      });
      setSavedFavKeys((prev) => new Set(prev).add(item.name));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save favorite');
    } finally {
      setSavingFavIdx(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="meal-recommender-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading) {
          onClose();
        }
      }}
    >
      <div className="animate-sheet-up relative max-h-[90dvh] w-full overflow-x-hidden overflow-y-auto rounded-t-3xl rounded-b-none border-t border-x border-white/10 bg-[#141720] px-4 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-[0_-24px_64px_rgba(0,0,0,0.85)] sm:max-w-2xl sm:rounded-3xl sm:border sm:p-6">
        <div
          aria-hidden="true"
          className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20 sm:hidden"
        />

        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#2EE6A6]/20 to-[#38BDF8]/20 text-[#2EE6A6]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="meal-recommender-title"
                className="text-base font-semibold text-white sm:text-lg"
              >
                มื้อต่อไปกินอะไรดี? · Next Meal AI
              </h2>
              <p className="text-xs text-slate-400">
                Smart meal picks matched to your remaining {goalType} macros
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close recommender modal"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Remaining Budget Strip */}
        <div className="mt-4 grid grid-cols-4 gap-2 rounded-2xl border border-white/10 bg-[#0F131C]/90 p-3 text-center">
          <div className="min-w-0">
            <div className="text-[10px] font-medium uppercase text-slate-400">Kcal Left</div>
            <div
              className={`tabular-nums mt-0.5 text-sm font-bold sm:text-base ${
                remCal < 0 ? 'text-[#FF5C6C]' : 'text-white'
              }`}
            >
              {remCal}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[10px] font-medium uppercase text-[#2EE6A6]">Protein</div>
            <div className="tabular-nums mt-0.5 text-sm font-bold text-[#2EE6A6] sm:text-base">
              {remP}g
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[10px] font-medium uppercase text-[#38BDF8]">Carbs</div>
            <div className="tabular-nums mt-0.5 text-sm font-bold text-[#38BDF8] sm:text-base">
              {remC}g
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[10px] font-medium uppercase text-[#FBBF24]">Fat</div>
            <div className="tabular-nums mt-0.5 text-sm font-bold text-[#FBBF24] sm:text-base">
              {remF}g
            </div>
          </div>
        </div>

        {/* Context Filter Pills */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {CONTEXT_OPTIONS.map((opt) => {
            const active = context === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={loading}
                onClick={() => handleSelectContext(opt.value)}
                className={`min-h-[38px] cursor-pointer rounded-full border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-60 ${
                  active
                    ? 'border-[#2EE6A6]/60 bg-[#2EE6A6]/15 text-[#2EE6A6]'
                    : 'border-white/10 bg-[#0A0C10]/85 text-slate-300 hover:bg-white/[0.05]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Preference Note + Refresh Row */}
        <div className="mt-3 flex min-w-0 items-center gap-2">
          <input
            type="text"
            value={preferenceNote}
            onChange={(e) => setPreferenceNote(e.target.value)}
            placeholder="ระบุเพิ่มเติม เช่น อยากได้เมนูน้ำซุป / ไม่กินหมู / ก่อนซ้อม…"
            maxLength={160}
            className="min-h-[42px] min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0A0C10]/90 px-3 py-2 text-base text-white placeholder:text-slate-500 focus:border-[#38BDF8]/60 focus:outline-none sm:text-xs"
          />
          <button
            type="button"
            disabled={loading}
            onClick={() =>
              void loadRecommendations(
                context,
                data?.suggestions.map((s) => s.name),
              )
            }
            className="inline-flex min-h-[42px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[#38BDF8]/35 bg-[#38BDF8]/15 px-3.5 py-2 text-xs font-semibold text-[#38BDF8] transition hover:bg-[#38BDF8]/25 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>สุ่มใหม่</span>
          </button>
        </div>

        {error ? (
          <p className="mt-2.5 rounded-xl border border-[#FFB020]/30 bg-[#FFB020]/10 px-3 py-2 text-xs text-[#FFB020]">
            {error} — แสดงเมนูแนะนำแบบคำนวณอัตโนมัติแทน
          </p>
        ) : null}

        {/* Coach Tip */}
        {data?.coachTip ? (
          <div className="mt-3 flex items-start gap-2 rounded-2xl border border-[#2EE6A6]/20 bg-[#2EE6A6]/8 px-3.5 py-2.5 text-xs text-slate-200">
            <Flame className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#2EE6A6]" />
            <div className="min-w-0 flex-1">
              <p className="leading-relaxed">{data.coachTip}</p>
            </div>
            <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[10px] font-semibold text-slate-400">
              {data.source === 'AI' ? 'Gemini AI' : 'Smart Match'}
            </span>
          </div>
        ) : null}

        {/* Suggestions List */}
        <div className="mt-4 space-y-2.5">
          {loading ? (
            [0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="animate-pulse rounded-2xl border border-white/5 bg-[#0F131C]/80 p-4"
              >
                <div className="flex justify-between gap-2">
                  <div className="h-4 w-48 rounded bg-white/10" />
                  <div className="h-5 w-16 rounded-full bg-[#2EE6A6]/15" />
                </div>
                <div className="mt-2 h-3 w-3/4 rounded bg-white/[0.06]" />
                <div className="mt-3 h-7 w-40 rounded bg-white/[0.06]" />
              </div>
            ))
          ) : (
            (data?.suggestions ?? []).map((item, idx) => {
              const isLogged = loggedKeys.has(item.name);
              const isSaved = savedFavKeys.has(item.name);
              return (
                <div
                  key={`${item.name}-${idx}`}
                  className="min-w-0 rounded-2xl border border-white/10 bg-[#0F131C]/85 p-3.5 transition hover:border-white/20"
                >
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                          {item.sourceHint}
                        </span>
                        <span className="rounded-full border border-[#2EE6A6]/30 bg-[#2EE6A6]/12 px-2 py-0.5 text-[10px] font-bold text-[#2EE6A6]">
                          {item.matchScore}% match
                        </span>
                      </div>
                      <h3 className="mt-1.5 text-sm font-semibold text-white">
                        {item.name}
                      </h3>
                      <p className="text-xs text-slate-400">
                        {item.subtitle} · {item.portionDesc}
                      </p>
                    </div>

                    <div className="tabular-nums shrink-0 text-right">
                      <div className="text-base font-bold text-white">
                        {Math.round(item.calories)}{' '}
                        <span className="text-[11px] font-normal text-slate-400">kcal</span>
                      </div>
                    </div>
                  </div>

                  <p className="mt-2 text-[11px] leading-snug text-slate-300">
                    {item.reason}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="tabular-nums rounded-lg bg-[#2EE6A6]/10 px-2 py-0.5 text-[11px] font-semibold text-[#2EE6A6]">
                        P {item.proteinG}g
                      </span>
                      <span className="tabular-nums rounded-lg bg-[#38BDF8]/10 px-2 py-0.5 text-[11px] font-semibold text-[#38BDF8]">
                        C {item.carbsG}g
                      </span>
                      <span className="tabular-nums rounded-lg bg-[#FBBF24]/10 px-2 py-0.5 text-[11px] font-semibold text-[#FBBF24]">
                        F {item.fatG}g
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {onSaveAsFavorite ? (
                        <button
                          type="button"
                          disabled={savingFavIdx === idx || isSaved}
                          onClick={() => void handleSaveFavorite(item, idx)}
                          aria-label={`Save ${item.name} as favorite`}
                          className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
                            isSaved
                              ? 'border-[#FFB020]/40 bg-[#FFB020]/15 text-[#FFB020]'
                              : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-[#FFB020]/40 hover:text-[#FFB020]'
                          }`}
                        >
                          {savingFavIdx === idx ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Star className={`h-3.5 w-3.5 ${isSaved ? 'fill-[#FFB020]' : ''}`} />
                          )}
                          <span>{isSaved ? 'Saved' : 'Save'}</span>
                        </button>
                      ) : null}

                      <button
                        type="button"
                        disabled={loggingIdx === idx || isLogged}
                        onClick={() => void handleLogSuggestion(item, idx)}
                        className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1 rounded-xl px-3.5 py-1.5 text-xs font-bold transition ${
                          isLogged
                            ? 'border border-[#2EE6A6]/40 bg-[#2EE6A6]/15 text-[#2EE6A6]'
                            : 'bg-[#2EE6A6] text-[#081016] hover:brightness-110'
                        }`}
                      >
                        {loggingIdx === idx ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : isLogged ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : (
                          <Plus className="h-3.5 w-3.5" />
                        )}
                        <span>{isLogged ? 'Logged!' : '+ Log Meal'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
