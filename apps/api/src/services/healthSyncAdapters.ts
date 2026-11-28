import {
  AppleHealthWebhookPayloadSchema,
  HealthSyncSourceSchema,
  type AppleHealthWebhookPayload,
  type HealthSyncSource,
} from '@health-dash/shared';

interface RawMetricSample {
  date?: unknown;
  startDate?: unknown;
  qty?: unknown;
  value?: unknown;
  avg?: unknown;
  Avg?: unknown;
  min?: unknown;
  Min?: unknown;
  asleep?: unknown;
  totalSleep?: unknown;
  inBed?: unknown;
}

interface RawHealthAutoExportMetric {
  name?: unknown;
  units?: unknown;
  data?: unknown;
}

function extractIsoDate(rawDate: unknown): string | undefined {
  if (typeof rawDate !== 'string') return undefined;
  const match = rawDate.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : undefined;
}

function toFiniteNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function roundTwo(val: number): number {
  return Math.round(val * 100) / 100;
}

function convertMassToKg(val: number, units: string): number {
  if (/\blb/i.test(units)) {
    return roundTwo(val * 0.45359237);
  }
  return roundTwo(val);
}

function convertEnergyToKcal(val: number, units: string): number {
  if (/^kj$/i.test(units.trim())) {
    return Math.round((val / 4.184) * 10) / 10;
  }
  return Math.round(val * 10) / 10;
}

function convertSleepToHours(val: number, units: string): number {
  const lower = units.trim().toLowerCase();
  if (lower.startsWith('min')) {
    return roundTwo(val / 60);
  }
  if (lower === 's' || lower.startsWith('sec')) {
    return roundTwo(val / 3600);
  }
  return roundTwo(val);
}

/**
 * Parses Health Auto Export (iOS) REST Automation JSON payloads into normalized VitalPulse daily payloads.
 * Supports `{ data: { metrics: [...] } }` and `{ metrics: [...] }`.
 */
export function parseHealthAutoExportPayload(
  rawBody: unknown,
): AppleHealthWebhookPayload[] {
  if (!rawBody || typeof rawBody !== 'object') {
    return [];
  }

  const root = rawBody as Record<string, unknown>;
  const dataObj =
    root.data && typeof root.data === 'object'
      ? (root.data as Record<string, unknown>)
      : root;
  const rawMetrics = dataObj.metrics;
  if (!Array.isArray(rawMetrics) || rawMetrics.length === 0) {
    return [];
  }

  const byDate = new Map<string, Record<string, unknown>>();
  const ensureDay = (date: string) => {
    let day = byDate.get(date);
    if (!day) {
      day = { recorded_date: date };
      byDate.set(date, day);
    }
    return day;
  };

  for (const rawMetric of rawMetrics) {
    if (!rawMetric || typeof rawMetric !== 'object') continue;
    const metric = rawMetric as RawHealthAutoExportMetric;
    const metricName =
      typeof metric.name === 'string' ? metric.name.trim().toLowerCase() : '';
    const units = typeof metric.units === 'string' ? metric.units.trim() : '';
    const samples = Array.isArray(metric.data) ? metric.data : [];
    if (!metricName || samples.length === 0) continue;

    for (const rawSample of samples) {
      if (!rawSample || typeof rawSample !== 'object') continue;
      const sample = rawSample as RawMetricSample;
      const date = extractIsoDate(sample.date ?? sample.startDate);
      if (!date) continue;

      const day = ensureDay(date);

      if (
        metricName.includes('weight') ||
        metricName === 'body_mass'
      ) {
        const qty = toFiniteNumber(sample.qty ?? sample.value ?? sample.avg ?? sample.Avg);
        if (qty !== undefined && qty > 0) {
          day.weight_kg = convertMassToKg(qty, units);
        }
      } else if (metricName.includes('body_fat')) {
        const qty = toFiniteNumber(sample.qty ?? sample.value ?? sample.avg ?? sample.Avg);
        if (qty !== undefined && qty >= 0) {
          day.body_fat_pct = qty;
        }
      } else if (
        metricName.includes('lean_body_mass') ||
        metricName.includes('skeletal_muscle') ||
        metricName.includes('muscle_mass')
      ) {
        const qty = toFiniteNumber(sample.qty ?? sample.value ?? sample.avg ?? sample.Avg);
        if (qty !== undefined && qty > 0) {
          day.skeletal_muscle_kg = convertMassToKg(qty, units);
        }
      } else if (metricName.includes('active_energy') || metricName.includes('active_calories')) {
        const qty = toFiniteNumber(sample.qty ?? sample.value);
        if (qty !== undefined && qty >= 0) {
          const prev = typeof day.active_calories === 'number' ? day.active_calories : 0;
          day.active_calories = Math.round((prev + convertEnergyToKcal(qty, units)) * 10) / 10;
        }
      } else if (
        metricName.includes('resting_heart_rate') ||
        metricName === 'resting_hr'
      ) {
        const qty = toFiniteNumber(
          sample.qty ?? sample.avg ?? sample.Avg ?? sample.min ?? sample.Min ?? sample.value,
        );
        if (qty !== undefined && qty > 0) {
          day.resting_hr = Math.round(qty * 10) / 10;
        }
      } else if (metricName.includes('sleep')) {
        const rawSleep = toFiniteNumber(
          sample.asleep ?? sample.totalSleep ?? sample.qty ?? sample.value ?? sample.inBed,
        );
        if (rawSleep !== undefined && rawSleep >= 0) {
          const hrs = convertSleepToHours(rawSleep, units || 'hr');
          const prev = typeof day.sleep_hours === 'number' ? day.sleep_hours : 0;
          day.sleep_hours = Math.min(24, roundTwo(prev + hrs));
        }
      }
    }
  }

  const parsedEntries: AppleHealthWebhookPayload[] = [];
  const sortedDates = Array.from(byDate.keys()).sort();

  for (const date of sortedDates) {
    const rawEntry = byDate.get(date)!;
    const hasMetric =
      rawEntry.weight_kg !== undefined ||
      rawEntry.body_fat_pct !== undefined ||
      rawEntry.skeletal_muscle_kg !== undefined ||
      rawEntry.resting_hr !== undefined ||
      rawEntry.sleep_hours !== undefined ||
      rawEntry.active_calories !== undefined;

    if (!hasMetric) continue;

    const validated = AppleHealthWebhookPayloadSchema.safeParse(rawEntry);
    if (validated.success) {
      parsedEntries.push(validated.data);
    }
  }

  return parsedEntries;
}

function mapAliasObjectToPayload(obj: Record<string, unknown>): Record<string, unknown> {
  return {
    recorded_date:
      obj.recorded_date ?? obj.recordedDate ?? obj.date,
    weight_kg:
      obj.weight_kg ?? obj.weightKg ?? obj.weight,
    body_fat_pct:
      obj.body_fat_pct ?? obj.bodyFatPct ?? obj.body_fat ?? obj.bodyFat,
    skeletal_muscle_kg:
      obj.skeletal_muscle_kg ??
      obj.skeletalMuscleKg ??
      obj.skeletalMuscleMassKg ??
      obj.muscle_kg ??
      obj.muscleKg,
    resting_hr:
      obj.resting_hr ?? obj.restingHr ?? obj.rhr,
    sleep_hours:
      obj.sleep_hours ?? obj.sleepHours ?? obj.sleep,
    active_calories:
      obj.active_calories ??
      obj.activeCalories ??
      obj.activeKcal ??
      obj.activeEnergy,
  };
}

/**
 * Normalizes generic single-object or batch payloads (Android Tasker, Health Connect bridges, custom scripts).
 */
export function normalizeGenericHealthSyncPayload(rawBody: unknown): {
  source: HealthSyncSource;
  entries: AppleHealthWebhookPayload[];
} {
  if (!rawBody || typeof rawBody !== 'object') {
    throw new Error('Request body must be a JSON object');
  }

  const root = rawBody as Record<string, unknown>;
  const parsedSource = HealthSyncSourceSchema.safeParse(root.source);
  const source: HealthSyncSource = parsedSource.success
    ? parsedSource.data
    : 'HEALTH_CONNECT';

  const rawItems: unknown[] = Array.isArray(root.entries)
    ? root.entries
    : Array.isArray(root.data)
      ? root.data
      : [root];

  if (rawItems.length === 0) {
    throw new Error('At least one health entry is required');
  }
  if (rawItems.length > 180) {
    throw new Error('Maximum 180 health entries per sync request');
  }

  const entries: AppleHealthWebhookPayload[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') {
      throw new Error('Each health entry must be an object');
    }
    const mapped = mapAliasObjectToPayload(item as Record<string, unknown>);
    const validated = AppleHealthWebhookPayloadSchema.safeParse(mapped);
    if (!validated.success) {
      const issue = validated.error.issues[0];
      throw new Error(
        issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid health entry payload',
      );
    }
    entries.push(validated.data);
  }

  return { source, entries };
}
