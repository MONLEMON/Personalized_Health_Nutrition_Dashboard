import type { BarcodeProductDTO } from '@health-dash/shared';

export type BarcodeLookupFn = (barcode: string) => Promise<BarcodeProductDTO>;

export type FetchLikeFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export interface LookupBarcodeOptions {
  fetchImpl?: FetchLikeFn;
  timeoutMs?: number;
}

interface OpenFoodFactsProductPayload {
  status?: number;
  product?: {
    code?: string;
    product_name?: string;
    product_name_th?: string;
    generic_name?: string;
    brands?: string;
    serving_size?: string;
    image_front_small_url?: string;
    image_url?: string;
    nutriments?: Record<string, unknown>;
  };
}

export class BarcodeLookupError extends Error {
  readonly statusCode: 502;

  constructor(message: string) {
    super(message);
    this.name = 'BarcodeLookupError';
    this.statusCode = 502;
  }
}

function readNum(nutriments: Record<string, unknown>, key: string): number | null {
  const raw = nutriments[key];
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return null;
}

function roundOne(val: number): number {
  return Math.round(val * 10) / 10;
}

function emptyNotFound(barcode: string): BarcodeProductDTO {
  return {
    barcode,
    found: false,
    productName: '',
    brand: null,
    servingSizeLabel: '1 serving',
    basis: 'serving',
    calories: 0,
    proteinG: 0,
    carbsG: 0,
    fatG: 0,
    imageUrl: null,
    source: 'OPEN_FOOD_FACTS',
  };
}

/**
 * Queries Open Food Facts API v2 by EAN/UPC barcode and normalizes serving vs 100g nutrition data.
 */
export async function lookupBarcodeOpenFoodFacts(
  barcode: string,
  options?: LookupBarcodeOptions,
): Promise<BarcodeProductDTO> {
  const cleanCode = barcode.trim();
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 8000;

  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(
    cleanCode,
  )}.json?fields=code,product_name,product_name_th,generic_name,brands,serving_size,image_front_small_url,image_url,nutriments`;

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'VitalPulse/1.0 (https://vitalpulse.app)',
      },
      signal: controller.signal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error';
    throw new BarcodeLookupError(`Open Food Facts request failed: ${message}`);
  } finally {
    clearTimeout(timerId);
  }

  if (response.status === 404) {
    return emptyNotFound(cleanCode);
  }
  if (!response.ok) {
    throw new BarcodeLookupError(
      `Open Food Facts returned HTTP ${response.status}`,
    );
  }

  let data: OpenFoodFactsProductPayload;
  try {
    data = (await response.json()) as OpenFoodFactsProductPayload;
  } catch {
    throw new BarcodeLookupError('Open Food Facts returned malformed JSON');
  }

  if (data.status !== 1 || !data.product) {
    return emptyNotFound(cleanCode);
  }

  const p = data.product;
  const nutriments = p.nutriments ?? {};

  const servingKcalRaw =
    readNum(nutriments, 'energy-kcal_serving') ??
    (() => {
      const kj = readNum(nutriments, 'energy-kj_serving') ?? readNum(nutriments, 'energy_serving');
      return kj !== null ? kj / 4.184 : null;
    })();
  const servingProt = readNum(nutriments, 'proteins_serving');
  const servingCarb = readNum(nutriments, 'carbohydrates_serving');
  const servingFat = readNum(nutriments, 'fat_serving');

  const hasServingData =
    Boolean(p.serving_size?.trim()) &&
    ((servingKcalRaw !== null && servingKcalRaw > 0) ||
      (servingProt !== null && servingProt > 0) ||
      (servingCarb !== null && servingCarb > 0) ||
      (servingFat !== null && servingFat > 0));

  const per100KcalRaw =
    readNum(nutriments, 'energy-kcal_100g') ??
    readNum(nutriments, 'energy-kcal') ??
    (() => {
      const kj = readNum(nutriments, 'energy-kj_100g') ?? readNum(nutriments, 'energy_100g');
      return kj !== null ? kj / 4.184 : null;
    })();
  const per100Prot = readNum(nutriments, 'proteins_100g') ?? readNum(nutriments, 'proteins');
  const per100Carb =
    readNum(nutriments, 'carbohydrates_100g') ?? readNum(nutriments, 'carbohydrates');
  const per100Fat = readNum(nutriments, 'fat_100g') ?? readNum(nutriments, 'fat');

  const useServing = hasServingData;
  const basis: 'serving' | '100g' = useServing ? 'serving' : '100g';
  const proteinG = roundOne((useServing ? servingProt : per100Prot) ?? 0);
  const carbsG = roundOne((useServing ? servingCarb : per100Carb) ?? 0);
  const fatG = roundOne((useServing ? servingFat : per100Fat) ?? 0);
  let calories = Math.round((useServing ? servingKcalRaw : per100KcalRaw) ?? 0);

  if (calories === 0 && (proteinG > 0 || carbsG > 0 || fatG > 0)) {
    calories = Math.round(proteinG * 4 + carbsG * 4 + fatG * 9);
  }

  const productName =
    p.product_name_th?.trim() ||
    p.product_name?.trim() ||
    p.generic_name?.trim() ||
    '';

  if (
    !productName ||
    (calories === 0 && proteinG === 0 && carbsG === 0 && fatG === 0)
  ) {
    return emptyNotFound(cleanCode);
  }

  const brand = p.brands?.split(',')[0]?.trim() || null;
  const servingSizeLabel = useServing
    ? p.serving_size!.trim()
    : '100 g';
  const imageUrl = p.image_front_small_url?.trim() || p.image_url?.trim() || null;

  return {
    barcode: cleanCode,
    found: true,
    productName,
    brand,
    servingSizeLabel,
    basis,
    calories,
    proteinG,
    carbsG,
    fatG,
    imageUrl,
    source: 'OPEN_FOOD_FACTS',
  };
}
