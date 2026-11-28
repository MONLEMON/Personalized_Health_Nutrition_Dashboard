import { describe, expect, it } from 'bun:test';
import type {
  BarcodeProductDTO,
  DashboardTodayResponse,
  HealthSyncBatchResponse,
  MealRecommendationResponseDTO,
  NutritionLogDTO,
  SyncStatusDTO,
} from '@health-dash/shared';
import { createApp } from '../../app';
import { InMemoryHealthRepository, SEED_USER_ID } from '../../db/repository';
import { signHs256Jwt } from '../../middleware/auth';
import { lookupBarcodeOpenFoodFacts } from '../barcode.service';
import {
  normalizeGenericHealthSyncPayload,
  parseHealthAutoExportPayload,
} from '../healthSyncAdapters';
import {
  buildDeterministicMealRecommendations,
  recommendMealsWithGemini,
} from '../mealRecommender.service';

const TEST_JWT_SECRET = 'phase9-test-jwt-secret-0123456789';
const USER_A = SEED_USER_ID;
const USER_B = '22222222-2222-4222-8222-222222222222';

function authHeaders(userId: string = USER_A) {
  return {
    Authorization: `Bearer ${signHs256Jwt({ sub: userId }, TEST_JWT_SECRET)}`,
  };
}

function createContext(overrides?: {
  recommendMeals?: typeof recommendMealsWithGemini;
  lookupBarcode?: typeof lookupBarcodeOpenFoodFacts;
}) {
  const repo = new InMemoryHealthRepository();
  const app = createApp(repo, {
    jwtSecret: TEST_JWT_SECRET,
    recommendMeals: overrides?.recommendMeals,
    lookupBarcode: overrides?.lookupBarcode,
  });
  return { repo, app };
}

describe('Phase 9: Meal Recommender, Barcode Lookup & Health Sync 2.0', () => {
  it('buildDeterministicMealRecommendations filters by context & excludes shown meals cleanly', () => {
    const res = buildDeterministicMealRecommendations({
      remainingCalories: 420,
      remainingProteinG: 40,
      remainingCarbsG: 35,
      remainingFatG: 12,
      goalType: 'CUT',
      context: 'CONVENIENCE_STORE',
      mealType: 'dinner',
      excludeNames: ['นมโปรตีน Hooray 30g + กล้วยหอม 1 ลูก'],
    });

    expect(res.source).toBe('FALLBACK');
    expect(res.context).toBe('CONVENIENCE_STORE');
    expect(res.suggestions.length).toBeGreaterThanOrEqual(2);
    expect(
      res.suggestions.some((s) => s.name === 'นมโปรตีน Hooray 30g + กล้วยหอม 1 ลูก'),
    ).toBe(false);
    expect(res.suggestions.every((s) => s.calories > 0 && s.matchScore >= 40)).toBe(true);
  });

  it('recommendMealsWithGemini falls back automatically when API key is missing or upstream fails', async () => {
    const missingKey = await recommendMealsWithGemini(
      {
        remainingCalories: 500,
        remainingProteinG: 45,
        remainingCarbsG: 40,
        remainingFatG: 15,
        goalType: 'CUT',
        context: 'THAI_STREET',
        mealType: 'lunch',
      },
      { apiKey: '' },
    );
    expect(missingKey.source).toBe('FALLBACK');
    expect(missingKey.suggestions.length).toBeGreaterThan(0);

    const upstreamFail = await recommendMealsWithGemini(
      {
        remainingCalories: 350,
        remainingProteinG: 35,
        remainingCarbsG: 20,
        remainingFatG: 10,
        goalType: 'CUT',
        context: 'HIGH_PROTEIN_SNACK',
        mealType: 'snack',
      },
      {
        apiKey: 'fake-key',
        generateContent: async () => {
          throw new Error('503 UNAVAILABLE');
        },
      },
    );
    expect(upstreamFail.source).toBe('FALLBACK');
    expect(upstreamFail.suggestions.length).toBeGreaterThan(0);
  });

  it('POST /api/nutrition/recommend enforces JWT auth, uses remaining dashboard macros, and invokes recommender', async () => {
    const unauth = await createContext().app.request('/api/nutrition/recommend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: 'CONVENIENCE_STORE' }),
    });
    expect(unauth.status).toBe(401);

    let capturedRemainingCal: number | undefined;
    const { app } = createContext({
      recommendMeals: async (input) => {
        capturedRemainingCal = input.remainingCalories;
        return {
          remainingBefore: {
            calories: input.remainingCalories,
            proteinG: input.remainingProteinG,
            carbsG: input.remainingCarbsG,
            fatG: input.remainingFatG,
          },
          context: input.context,
          coachTip: 'Mock AI tip for test',
          source: 'AI',
          suggestions: [
            {
              name: '7-Eleven อกไก่นุ่ม + ไข่ต้ม',
              subtitle: 'Mocked AI Suggestion',
              portionDesc: '1 ชุด',
              sourceHint: '7-Eleven',
              calories: 255,
              proteinG: 36,
              carbsG: 2,
              fatG: 11,
              matchScore: 97,
              reason: 'ตรงงบโปรตีน',
              mealType: 'dinner',
            },
          ],
        };
      },
    });

    const dashRes = await app.request('/api/dashboard/today', {
      headers: authHeaders(),
    });
    const dash = (await dashRes.json()) as DashboardTodayResponse;

    const recRes = await app.request('/api/nutrition/recommend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ context: 'CONVENIENCE_STORE' }),
    });
    expect(recRes.status).toBe(200);
    const body = (await recRes.json()) as MealRecommendationResponseDTO;
    expect(body.source).toBe('AI');
    expect(capturedRemainingCal).toBe(Math.round(dash.energy.remainingCalories));
    expect(body.suggestions[0]?.name).toBe('7-Eleven อกไก่นุ่ม + ไข่ต้ม');
  });

  it('lookupBarcodeOpenFoodFacts handles serving nutrition, 100g kJ fallback, and missing products', async () => {
    const servingProduct = await lookupBarcodeOpenFoodFacts('8851959132012', {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            status: 1,
            product: {
              product_name_th: 'นมโปรตีนสูง รสช็อกโกแลต',
              brands: 'Hooray!',
              serving_size: '340 ml',
              nutriments: {
                'energy-kcal_serving': 190,
                proteins_serving: 29,
                carbohydrates_serving: 12,
                fat_serving: 3,
              },
            },
          }),
          { status: 200 },
        ),
    });
    expect(servingProduct.found).toBe(true);
    expect(servingProduct.basis).toBe('serving');
    expect(servingProduct.servingSizeLabel).toBe('340 ml');
    expect(servingProduct.calories).toBe(190);
    expect(servingProduct.proteinG).toBe(29);

    const per100Product = await lookupBarcodeOpenFoodFacts('1234567890123', {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            status: 1,
            product: {
              product_name: 'Rolled Oats',
              nutriments: {
                'energy-kj_100g': 1590,
                proteins_100g: 13.2,
                carbohydrates_100g: 67.4,
                fat_100g: 6.5,
              },
            },
          }),
          { status: 200 },
        ),
    });
    expect(per100Product.found).toBe(true);
    expect(per100Product.basis).toBe('100g');
    expect(per100Product.servingSizeLabel).toBe('100 g');
    expect(per100Product.calories).toBe(Math.round(1590 / 4.184));

    const notFound = await lookupBarcodeOpenFoodFacts('9999999999999', {
      fetchImpl: async () => new Response('', { status: 404 }),
    });
    expect(notFound.found).toBe(false);
  });

  it('GET /api/nutrition/barcode/:code validates code before /:id parameterized route and rejects bad codes', async () => {
    const { app } = createContext({
      lookupBarcode: async (code): Promise<BarcodeProductDTO> => ({
        barcode: code,
        found: true,
        productName: 'CP อกไก่นุ่ม',
        brand: 'CP',
        servingSizeLabel: '90 g',
        basis: 'serving',
        calories: 100,
        proteinG: 20,
        carbsG: 1,
        fatG: 1.5,
        imageUrl: null,
        source: 'OPEN_FOOD_FACTS',
      }),
    });

    const unauth = await app.request('/api/nutrition/barcode/8851959132012');
    expect(unauth.status).toBe(401);

    const badCode = await app.request('/api/nutrition/barcode/not-digits', {
      headers: authHeaders(),
    });
    expect(badCode.status).toBe(400);

    const okRes = await app.request('/api/nutrition/barcode/8851959132012', {
      headers: authHeaders(),
    });
    expect(okRes.status).toBe(200);
    const product = (await okRes.json()) as BarcodeProductDTO;
    expect(product.found).toBe(true);
    expect(product.productName).toBe('CP อกไก่นุ่ม');

    // Ensure parameterized PATCH /:id route still matches meal edits cleanly after /barcode/:code
    const createRes = await app.request('/api/nutrition', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        itemName: 'Test Item',
        mealType: 'snack',
        calories: 120,
        proteinG: 10,
        carbsG: 12,
        fatG: 3,
      }),
    });
    const created = (await createRes.json()) as NutritionLogDTO;
    const patchRes = await app.request(`/api/nutrition/${created.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        itemName: 'Updated Item',
        mealType: 'snack',
        calories: 130,
        proteinG: 11,
        carbsG: 12,
        fatG: 3.5,
      }),
    });
    expect(patchRes.status).toBe(200);
  });

  it('parseHealthAutoExportPayload converts lb->kg, kJ->kcal, sleep minutes->hours & body fat ratio', () => {
    const entries = parseHealthAutoExportPayload({
      data: {
        metrics: [
          {
            name: 'weight_body_mass',
            units: 'lb',
            data: [{ date: '2026-11-27 07:00:00 +0700', qty: 165.347 }],
          },
          {
            name: 'body_fat_percentage',
            units: '%',
            data: [{ date: '2026-11-27 07:00:00 +0700', qty: 0.162 }],
          },
          {
            name: 'active_energy',
            units: 'kJ',
            data: [
              { date: '2026-11-27 10:00:00 +0700', qty: 1000 },
              { date: '2026-11-27 18:00:00 +0700', qty: 1092 },
            ],
          },
          {
            name: 'sleep_analysis',
            units: 'min',
            data: [{ date: '2026-11-27 07:00:00 +0700', asleep: 450 }],
          },
          {
            name: 'resting_heart_rate',
            units: 'bpm',
            data: [{ date: '2026-11-27 07:00:00 +0700', qty: 53 }],
          },
        ],
      },
    });

    expect(entries).toHaveLength(1);
    expect(entries[0]?.recorded_date).toBe('2026-11-27');
    expect(entries[0]?.weight_kg).toBeCloseTo(75.0, 1);
    expect(entries[0]?.body_fat_pct).toBe(16.2);
    expect(entries[0]?.active_calories).toBe(500);
    expect(entries[0]?.sleep_hours).toBe(7.5);
    expect(entries[0]?.resting_hr).toBe(53);
  });

  it('normalizeGenericHealthSyncPayload supports single & batch camelCase aliases and rejects invalid input', () => {
    const normalized = normalizeGenericHealthSyncPayload({
      source: 'HEALTH_CONNECT',
      entries: [
        {
          recordedDate: '2026-11-26',
          weightKg: 74.8,
          sleepHours: 7.4,
          restingHr: 54,
          activeCalories: 410,
        },
        {
          date: '2026-11-27',
          weight: 74.6,
          bodyFat: 16.1,
        },
      ],
    });
    expect(normalized.source).toBe('HEALTH_CONNECT');
    expect(normalized.entries).toHaveLength(2);
    expect(normalized.entries[0]?.weight_kg).toBe(74.8);
    expect(normalized.entries[1]?.body_fat_pct).toBe(16.1);

    expect(() =>
      normalizeGenericHealthSyncPayload({ entries: [] }),
    ).toThrow();
  });

  it('Health Sync 2.0 webhook endpoints enforce per-user key / JWT isolation and update sync status', async () => {
    const { app } = createContext();

    // Generate personal webhook key for USER_A
    const keyRes = await app.request('/api/settings/webhook-key', {
      method: 'POST',
      headers: authHeaders(USER_A),
    });
    expect(keyRes.status).toBe(201);
    const { api_key } = (await keyRes.json()) as { api_key: string };

    // 401 without valid X-API-Key
    const badAutoRes = await app.request('/api/webhooks/health-auto-export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'hk_live_invalid' },
      body: JSON.stringify({ data: { metrics: [] } }),
    });
    expect(badAutoRes.status).toBe(401);

    // Health Auto Export sync with valid key
    const autoRes = await app.request('/api/webhooks/health-auto-export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': api_key },
      body: JSON.stringify({
        data: {
          metrics: [
            {
              name: 'weight_body_mass',
              units: 'kg',
              data: [{ date: '2026-11-26 08:00:00 +0700', qty: 74.7 }],
            },
            {
              name: 'active_energy',
              units: 'kcal',
              data: [{ date: '2026-11-26 21:00:00 +0700', qty: 515 }],
            },
          ],
        },
      }),
    });
    expect(autoRes.status).toBe(200);
    const autoBody = (await autoRes.json()) as HealthSyncBatchResponse;
    expect(autoBody.ok).toBe(true);
    expect(autoBody.source).toBe('HEALTH_AUTO_EXPORT');
    expect(autoBody.days_synced).toBe(1);
    expect(autoBody.updated_dates).toEqual(['2026-11-26']);

    // Generic Android Health Connect webhook
    const hcRes = await app.request('/api/webhooks/health-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': api_key },
      body: JSON.stringify({
        source: 'HEALTH_CONNECT',
        recordedDate: '2026-11-27',
        weightKg: 74.5,
        sleepHours: 7.8,
      }),
    });
    expect(hcRes.status).toBe(200);
    const hcBody = (await hcRes.json()) as HealthSyncBatchResponse;
    expect(hcBody.source).toBe('HEALTH_CONNECT');
    expect(hcBody.days_synced).toBe(1);

    // Status reflects latest sync for USER_A, while USER_B stays NEVER
    const statusARes = await app.request('/api/webhooks/status', {
      headers: authHeaders(USER_A),
    });
    const statusA = (await statusARes.json()) as SyncStatusDTO;
    expect(statusA.status).toBe('SUCCESS');

    const statusBRes = await app.request('/api/webhooks/status', {
      headers: authHeaders(USER_B),
    });
    const statusB = (await statusBRes.json()) as SyncStatusDTO;
    expect(statusB.status).toBe('NEVER');

    // Samsung Health batch import requires JWT and writes cleanly
    const unauthImport = await app.request('/api/webhooks/import-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'SAMSUNG_HEALTH',
        entries: [{ recorded_date: '2026-11-25', weight_kg: 74.9 }],
      }),
    });
    expect(unauthImport.status).toBe(401);

    const importRes = await app.request('/api/webhooks/import-batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(USER_A) },
      body: JSON.stringify({
        source: 'SAMSUNG_HEALTH',
        entries: [
          { recorded_date: '2026-11-24', weight_kg: 75.1, sleep_hours: 7.2 },
          { recorded_date: '2026-11-25', active_calories: 440, resting_hr: 52 },
        ],
      }),
    });
    expect(importRes.status).toBe(200);
    const importBody = (await importRes.json()) as HealthSyncBatchResponse;
    expect(importBody.source).toBe('SAMSUNG_HEALTH');
    expect(importBody.days_synced).toBe(2);
    expect(importBody.updated_dates).toEqual(['2026-11-24', '2026-11-25']);
  });
});
