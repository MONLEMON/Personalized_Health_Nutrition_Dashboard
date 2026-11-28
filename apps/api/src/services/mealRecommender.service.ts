import {
  GoogleGenAI,
  Type,
  type GenerateContentConfig,
  type Part,
  type Schema,
} from '@google/genai';
import type {
  GoalType,
  LoggableMealType,
  MealRecommendationContext,
  MealRecommendationItemDTO,
  MealRecommendationResponseDTO,
} from '@health-dash/shared';
import { z } from 'zod';
import { loadRootEnv } from '../db/load-env';
import {
  DEFAULT_ATTEMPT_TIMEOUT_MS,
  DEFAULT_GEMINI_MODEL,
  FALLBACK_GEMINI_MODELS,
  type GeminiGenerateContentFn,
} from './aiNutrition';

export interface RecommendMealsInput {
  remainingCalories: number;
  remainingProteinG: number;
  remainingCarbsG: number;
  remainingFatG: number;
  goalType: GoalType;
  context: MealRecommendationContext;
  mealType: LoggableMealType;
  preferenceNote?: string;
  excludeNames?: string[];
  savedMealNames?: string[];
}

export interface RecommendMealsOptions {
  apiKey?: string;
  model?: string;
  attemptTimeoutMs?: number;
  generateContent?: GeminiGenerateContentFn;
}

export type MealRecommenderFn = (
  input: RecommendMealsInput,
  options?: RecommendMealsOptions,
) => Promise<MealRecommendationResponseDTO>;

const RETRYABLE_ERROR_RE =
  /\b(404|429|500|502|503|504)\b|NOT_FOUND|UNAVAILABLE|RESOURCE_EXHAUSTED|INTERNAL|DEADLINE_EXCEEDED|timeout|timed out|ETIMEDOUT|ECONNRESET|fetch failed|high demand|overloaded|no longer available/i;

const RawAiRecommendationSchema = z.object({
  coachTip: z.string().trim().min(1).max(320),
  suggestions: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        subtitle: z.string().trim().min(1).max(160),
        portionDesc: z.string().trim().min(1).max(120),
        sourceHint: z.string().trim().min(1).max(80),
        calories: z.coerce.number().min(0).max(5000),
        proteinG: z.coerce.number().min(0).max(500),
        carbsG: z.coerce.number().min(0).max(700),
        fatG: z.coerce.number().min(0).max(500),
        matchScore: z.coerce.number().min(0).max(100),
        reason: z.string().trim().min(1).max(240),
        mealType: z.enum(['breakfast', 'lunch', 'dinner', 'snack']),
      }),
    )
    .min(1)
    .max(5),
});

const RECOMMEND_MEALS_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    coachTip: {
      type: Type.STRING,
      description: 'Concise practical Thai coaching tip tailored to the user remaining calories and macros.',
    },
    suggestions: {
      type: Type.ARRAY,
      description: '3 to 4 realistic meal suggestions matching the remaining macros and chosen food context.',
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          subtitle: { type: Type.STRING },
          portionDesc: { type: Type.STRING },
          sourceHint: { type: Type.STRING },
          calories: { type: Type.NUMBER },
          proteinG: { type: Type.NUMBER },
          carbsG: { type: Type.NUMBER },
          fatG: { type: Type.NUMBER },
          matchScore: { type: Type.NUMBER },
          reason: { type: Type.STRING },
          mealType: {
            type: Type.STRING,
            format: 'enum',
            enum: ['breakfast', 'lunch', 'dinner', 'snack'],
          },
        },
        required: [
          'name',
          'subtitle',
          'portionDesc',
          'sourceHint',
          'calories',
          'proteinG',
          'carbsG',
          'fatG',
          'matchScore',
          'reason',
          'mealType',
        ],
      },
    },
  },
  required: ['coachTip', 'suggestions'],
};

const SYSTEM_INSTRUCTION = `You are VitalPulse's expert Thai sports nutritionist and meal planner.
Given the user's remaining daily calorie and macronutrient budgets (Protein, Carbs, Fat), their goal (CUT / MAINTAIN / BULK), meal slot, and food context (ANY, THAI_STREET, CONVENIENCE_STORE [7-Eleven Thailand], HOME_COOKED, HIGH_PROTEIN_SNACK), recommend 3 to 4 specific, realistic meals easily available in Thailand.

Rules:
- Respect remaining calories and macros closely: if remainingProteinG is high while remainingCalories is moderate/tight, prioritize lean high-protein options; if calories are nearly full (<= 150 kcal), suggest ultra-light high-protein or low-cal hydration/recovery options.
- Ensure Atwater consistency for every item: calories ≈ (4 * proteinG) + (4 * carbsG) + (9 * fatG) within ±12%.
- Round calories & matchScore to whole integers and P/C/F to 1 decimal place max.
- Never repeat any item listed in excludeNames.
- Use natural Thai food names paired with concise English context where helpful. Write coachTip and reason in concise, practical Thai.`;

interface CatalogTemplate {
  context: Exclude<MealRecommendationContext, 'ANY'>;
  name: string;
  subtitle: string;
  portionDesc: string;
  sourceHint: string;
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  defaultMealType: LoggableMealType;
  scalable?: boolean;
}

const CATALOG: CatalogTemplate[] = [
  {
    context: 'THAI_STREET',
    name: 'ข้าวกะเพราอกไก่ไม่ใส่น้ำมัน + ไข่ต้ม',
    subtitle: 'กะเพราอกไก่ลีน 120g + ข้าว 1 ทัพพี + ไข่ต้ม 1 ฟอง',
    portionDesc: '1 กล่อง (ข้าว ~100g + อกไก่ ~120g + ไข่ต้ม 1 ฟอง)',
    sourceHint: 'ร้านตามสั่ง',
    calories: 385,
    proteinG: 37,
    carbsG: 39,
    fatG: 8,
    defaultMealType: 'lunch',
    scalable: true,
  },
  {
    context: 'THAI_STREET',
    name: 'เกาเหลาหมูชิ้นลูกชิ้น + ข้าวสวยครึ่งจาน',
    subtitle: 'ซุปใสโปรตีนดี ไขมันต่ำ ย่อยง่าย',
    portionDesc: '1 ชาม + ข้าว ~90g',
    sourceHint: 'ร้านก๋วยเตี๋ยว',
    calories: 360,
    proteinG: 29,
    carbsG: 38,
    fatG: 9,
    defaultMealType: 'dinner',
    scalable: true,
  },
  {
    context: 'THAI_STREET',
    name: 'ส้มตำไทย (ไม่หวาน) + ไก่ย่างอกลอกหนัง',
    subtitle: 'เน้นโปรตีนอกไก่ + ไฟเบอร์สูง แคลต่ำ',
    portionDesc: 'ตำไทย 1 จาน + อกไก่ย่าง ~150g',
    sourceHint: 'ร้านส้มตำ',
    calories: 345,
    proteinG: 39,
    carbsG: 26,
    fatG: 8,
    defaultMealType: 'dinner',
    scalable: true,
  },
  {
    context: 'CONVENIENCE_STORE',
    name: 'อกไก่นุ่มพริกไทยดำ 7-Eleven + ไข่ต้ม CP 2 ฟอง',
    subtitle: 'คอมโบโปรตีนแน่น ไขมันต่ำ หาได้ทุกสาขา',
    portionDesc: 'อกไก่ 1 ซอง (90g) + ไข่ต้ม 2 ฟอง',
    sourceHint: '7-Eleven',
    calories: 255,
    proteinG: 36,
    carbsG: 2,
    fatG: 11,
    defaultMealType: 'lunch',
    scalable: true,
  },
  {
    context: 'CONVENIENCE_STORE',
    name: 'นมโปรตีน Hooray 30g + กล้วยหอม 1 ลูก',
    subtitle: 'ครบโปรตีนไว + คาร์บเติมพลังก่อน/หลังซ้อม',
    portionDesc: '1 ขวด (340ml) + กล้วย 1 ผล',
    sourceHint: '7-Eleven',
    calories: 290,
    proteinG: 31,
    carbsG: 32,
    fatG: 4,
    defaultMealType: 'snack',
  },
  {
    context: 'CONVENIENCE_STORE',
    name: 'ข้าวไรซ์เบอร์รี่ + อกไก่ย่างถ่าน + ไข่ตุ๋นคัพ',
    subtitle: 'มื้อหลักอิ่มท้อง คาร์บเชิงซ้อน + โปรตีนสูง',
    portionDesc: '1 ชุด (ข้าว 150g + อกไก่ 1 ชิ้น + ไข่ตุ๋น 1 ถ้วย)',
    sourceHint: '7-Eleven',
    calories: 470,
    proteinG: 38,
    carbsG: 50,
    fatG: 11,
    defaultMealType: 'dinner',
  },
  {
    context: 'HOME_COOKED',
    name: 'อกไก่ย่างหม้อทอดไร้น้ำมัน + ข้าวสวย + บรอกโคลี',
    subtitle: 'คุมน้ำมันแม่นยำ 100% โปรตีนสะอาด',
    portionDesc: 'อกไก่สุก 150g + ข้าว 150g + ผักนึ่ง',
    sourceHint: 'ทำกินเอง',
    calories: 455,
    proteinG: 49,
    carbsG: 46,
    fatG: 6,
    defaultMealType: 'dinner',
    scalable: true,
  },
  {
    context: 'HOME_COOKED',
    name: 'แซลมอนย่าง + ข้าวกล้อง + อะโวคาโด/ผักสลัด',
    subtitle: 'ได้ Omega-3 และไขมันดีควบคู่โปรตีน',
    portionDesc: 'แซลมอน 130g + ข้าวกล้อง 120g + ผัก',
    sourceHint: 'ทำกินเอง',
    calories: 490,
    proteinG: 33,
    carbsG: 38,
    fatG: 22,
    defaultMealType: 'dinner',
  },
  {
    context: 'HOME_COOKED',
    name: 'ข้าวโอ๊ตต้ม + Whey Isolate + เบอร์รี',
    subtitle: 'มื้อเช้า/ก่อนซ้อม ย่อยสบาย คาร์บนิ่ง',
    portionDesc: 'ข้าวโอ๊ต 45g + เวย์ 1 สกู๊ป + ผลไม้',
    sourceHint: 'ทำกินเอง',
    calories: 325,
    proteinG: 31,
    carbsG: 39,
    fatG: 4.5,
    defaultMealType: 'breakfast',
  },
  {
    context: 'HIGH_PROTEIN_SNACK',
    name: 'Whey Isolate 1 สกู๊ป ชงน้ำเย็น',
    subtitle: 'โปรตีนล้วน 26g แคลอรี่เบา ปิดยอดโปรตีนทันที',
    portionDesc: '1 สกู๊ป (30g) + น้ำ 300ml',
    sourceHint: 'ของว่างโปรตีนสูง',
    calories: 115,
    proteinG: 26,
    carbsG: 1.5,
    fatG: 0.5,
    defaultMealType: 'snack',
  },
  {
    context: 'HIGH_PROTEIN_SNACK',
    name: 'กรีกโยเกิร์ต 0% 150g + น้ำผึ้ง 1 ชช.',
    subtitle: 'โปรตีนเคซีนอิ่มนาน เหมาะมื้อดึก',
    portionDesc: '1 ถ้วย (150g)',
    sourceHint: 'ของว่างโปรตีนสูง',
    calories: 135,
    proteinG: 15,
    carbsG: 14,
    fatG: 1.5,
    defaultMealType: 'snack',
  },
  {
    context: 'HIGH_PROTEIN_SNACK',
    name: 'ไข่ขาวพาสเจอร์ไรส์นึ่ง 200g / ไข่ต้ม 2 ฟอง (เอาแต่ไข่ขาว)',
    subtitle: 'เติมโปรตีนเกือบไม่มีไขมันและคาร์บ',
    portionDesc: '200g',
    sourceHint: 'ของว่างโปรตีนสูง',
    calories: 105,
    proteinG: 22,
    carbsG: 2,
    fatG: 0.5,
    defaultMealType: 'snack',
  },
];

function roundOne(val: number): number {
  return Math.round(val * 10) / 10;
}

function clampScore(val: number): number {
  return Math.max(40, Math.min(99, Math.round(val)));
}

function normalizeSuggestion(
  item: Omit<MealRecommendationItemDTO, 'mealType'> & { mealType?: LoggableMealType },
  defaultMealType: LoggableMealType,
): MealRecommendationItemDTO {
  const proteinG = Math.max(0, roundOne(item.proteinG));
  const carbsG = Math.max(0, roundOne(item.carbsG));
  const fatG = Math.max(0, roundOne(item.fatG));
  let calories = Math.max(0, Math.round(item.calories));
  const atwater = Math.round(proteinG * 4 + carbsG * 4 + fatG * 9);
  if ((calories === 0 && atwater > 10) || (atwater > 0 && Math.abs(calories - atwater) / Math.max(calories, atwater) > 0.25)) {
    calories = atwater;
  }

  return {
    name: item.name,
    subtitle: item.subtitle,
    portionDesc: item.portionDesc,
    sourceHint: item.sourceHint,
    calories,
    proteinG,
    carbsG,
    fatG,
    matchScore: clampScore(item.matchScore),
    reason: item.reason,
    mealType: item.mealType ?? defaultMealType,
  };
}

function computeMatchScore(
  item: { calories: number; proteinG: number; carbsG: number; fatG: number },
  targetCal: number,
  remP: number,
  remC: number,
  remF: number,
): number {
  const calDiffRatio =
    targetCal > 0
      ? Math.abs(item.calories - targetCal) / Math.max(targetCal, 200)
      : item.calories > 180
        ? 0.65
        : 0.2;
  let score = 96 - calDiffRatio * 42;
  if (remP >= 20 && item.proteinG >= 22) {
    score += 4;
  } else if (remP >= 20 && item.proteinG < 12) {
    score -= 10;
  }
  if (remC < 25 && item.carbsG > 38) {
    score -= 8;
  }
  if (remF < 10 && item.fatG > 16) {
    score -= 8;
  }
  return clampScore(score);
}

/**
 * Deterministic fallback meal recommender used when Gemini is unavailable or running offline/demo.
 */
export function buildDeterministicMealRecommendations(
  input: RecommendMealsInput,
): MealRecommendationResponseDTO {
  const remCalories = Math.round(input.remainingCalories);
  const remProtein = roundOne(input.remainingProteinG);
  const remCarbs = roundOne(input.remainingCarbsG);
  const remFat = roundOne(input.remainingFatG);

  const excludeSet = new Set(
    (input.excludeNames ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
  );

  const targetBudget = remCalories > 120 ? Math.min(remCalories, 750) : 140;

  let pool =
    input.context === 'ANY'
      ? CATALOG
      : CATALOG.filter((item) => item.context === input.context);
  pool = pool.filter((item) => !excludeSet.has(item.name.toLowerCase()));
  if (pool.length < 3) {
    pool = CATALOG.filter((item) => !excludeSet.has(item.name.toLowerCase()));
  }

  const candidates = pool.map((tpl) => {
    let scale = 1;
    if (tpl.scalable && remCalories > 150 && tpl.calories > remCalories * 1.15) {
      scale = Math.max(0.65, Math.min(1, remCalories / tpl.calories));
    }
    const cal = Math.round(tpl.calories * scale);
    const p = roundOne(tpl.proteinG * scale);
    const c = roundOne(tpl.carbsG * scale);
    const f = roundOne(tpl.fatG * scale);
    const portionDesc =
      scale < 0.92 ? `${tpl.portionDesc} (ปรับส่วน ~${Math.round(scale * 100)}%)` : tpl.portionDesc;
    const matchScore = computeMatchScore(
      { calories: cal, proteinG: p, carbsG: c, fatG: f },
      targetBudget,
      remProtein,
      remCarbs,
      remFat,
    );

    const reasonParts: string[] = [];
    if (p >= 25) reasonParts.push(`โปรตีนสูง ${p}g`);
    if (remCalories > 0 && cal <= remCalories) {
      reasonParts.push(`พอดีงบที่เหลือ (${cal} kcal)`);
    } else if (remCalories <= 0) {
      reasonParts.push('แคลอรี่เบา เติมโปรตีนโดยไม่บวมแคล');
    } else {
      reasonParts.push(`${cal} kcal คุมไขมันที่ ${f}g`);
    }

    return normalizeSuggestion(
      {
        name: tpl.name,
        subtitle: tpl.subtitle,
        portionDesc,
        sourceHint: tpl.sourceHint,
        calories: cal,
        proteinG: p,
        carbsG: c,
        fatG: f,
        matchScore,
        reason: reasonParts.join(' · '),
        mealType: input.mealType ?? tpl.defaultMealType,
      },
      input.mealType,
    );
  });

  candidates.sort((a, b) => b.matchScore - a.matchScore);

  const coachTip =
    remCalories <= 0
      ? `วันนี้เกินเป้าแล้ว ${Math.abs(remCalories)} kcal หากยังหิวแนะนำเน้นโปรตีนล้วนแคลต่ำหรือหยุดทานเพื่อรักษายอดสัปดาห์`
      : remProtein >= 25 && remCalories <= 350
        ? `เหลือ ${remCalories} kcal แต่ยังขาดโปรตีน ${Math.round(remProtein)}g — เน้นเมนูโปรตีนลีน (ไขมันและแป้งต่ำ)`
        : `ยังมีพื้นที่เหลือ ${remCalories} kcal (P ${Math.round(Math.max(0, remProtein))}g · C ${Math.round(Math.max(0, remCarbs))}g · F ${Math.round(Math.max(0, remFat))}g) เลือกเมนูที่ชอบด้านล่างได้เลย`;

  return {
    remainingBefore: {
      calories: remCalories,
      proteinG: remProtein,
      carbsG: remCarbs,
      fatG: remFat,
    },
    context: input.context,
    coachTip,
    source: 'FALLBACK',
    suggestions: candidates.slice(0, 4),
  };
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timerId = setTimeout(() => {
      reject(new Error('TIMEOUT: Gemini request timed out'));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}

function extractJson(rawText: string): unknown {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  return JSON.parse(candidate);
}

/**
 * Recommends 3-4 meals tailored to remaining daily calories & macros via Gemini AI,
 * falling back cleanly to deterministic macro-matched meals on missing API key or upstream failure.
 */
export async function recommendMealsWithGemini(
  input: RecommendMealsInput,
  options?: RecommendMealsOptions,
): Promise<MealRecommendationResponseDTO> {
  loadRootEnv();

  const resolvedApiKey =
    options?.apiKey !== undefined
      ? options.apiKey.trim()
      : (process.env.GEMINI_API_KEY?.trim() ?? '');

  if (!options?.generateContent && !resolvedApiKey) {
    return buildDeterministicMealRecommendations(input);
  }

  const explicitModel = options?.model?.trim();
  const primaryModel = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const candidateModels = explicitModel
    ? [explicitModel]
    : Array.from(new Set([primaryModel, ...FALLBACK_GEMINI_MODELS]));

  const remCal = Math.round(input.remainingCalories);
  const remP = roundOne(input.remainingProteinG);
  const remC = roundOne(input.remainingCarbsG);
  const remF = roundOne(input.remainingFatG);

  const promptLines = [
    `Goal: ${input.goalType}`,
    `Preferred meal slot: ${input.mealType}`,
    `Food context: ${input.context}`,
    `Remaining today: calories=${remCal} kcal, protein=${remP}g, carbs=${remC}g, fat=${remF}g`,
  ];
  if (input.preferenceNote?.trim()) {
    promptLines.push(`User preference note: ${input.preferenceNote.trim()}`);
  }
  if (input.savedMealNames && input.savedMealNames.length > 0) {
    promptLines.push(`User saved favorites (for taste inspiration): ${input.savedMealNames.slice(0, 8).join(', ')}`);
  }
  if (input.excludeNames && input.excludeNames.length > 0) {
    promptLines.push(`Do NOT suggest these already shown meals: ${input.excludeNames.join(', ')}`);
  }

  const parts: Part[] = [{ text: promptLines.join('\n') }];
  const config: GenerateContentConfig = {
    systemInstruction: SYSTEM_INSTRUCTION,
    responseMimeType: 'application/json',
    responseSchema: RECOMMEND_MEALS_RESPONSE_SCHEMA,
    temperature: 0.4,
    maxOutputTokens: 2048,
  };

  const attemptTimeoutMs =
    typeof options?.attemptTimeoutMs === 'number' &&
    Number.isFinite(options.attemptTimeoutMs) &&
    options.attemptTimeoutMs > 0
      ? options.attemptTimeoutMs
      : DEFAULT_ATTEMPT_TIMEOUT_MS;

  const ai = options?.generateContent
    ? null
    : new GoogleGenAI({ apiKey: resolvedApiKey });

  for (let i = 0; i < candidateModels.length; i++) {
    const model = candidateModels[i];
    const hasNext = i < candidateModels.length - 1;
    try {
      const reqPromise = options?.generateContent
        ? options.generateContent({ model, contents: parts, config })
        : ai!.models.generateContent({ model, contents: parts, config });
      reqPromise.catch(() => {});

      const res = await runWithTimeout(reqPromise, attemptTimeoutMs);
      if (!res.text || !res.text.trim()) {
        if (hasNext) continue;
        break;
      }

      const parsedJson = extractJson(res.text);
      const validated = RawAiRecommendationSchema.safeParse(parsedJson);
      if (!validated.success) {
        if (hasNext) continue;
        break;
      }

      return {
        remainingBefore: {
          calories: remCal,
          proteinG: remP,
          carbsG: remC,
          fatG: remF,
        },
        context: input.context,
        coachTip: validated.data.coachTip,
        source: 'AI',
        suggestions: validated.data.suggestions.map((s) =>
          normalizeSuggestion(s, input.mealType),
        ),
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Upstream error';
      if (hasNext && RETRYABLE_ERROR_RE.test(msg)) {
        continue;
      }
      if (!hasNext) {
        break;
      }
    }
  }

  return buildDeterministicMealRecommendations(input);
}
