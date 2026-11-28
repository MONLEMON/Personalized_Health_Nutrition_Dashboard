import { Hono, type MiddlewareHandler } from 'hono';
import {
  AppleHealthWebhookPayloadSchema,
  HealthSyncBatchImportSchema,
  type AppleHealthWebhookPayload,
  type HealthSyncBatchResponse,
  type HealthSyncSource,
} from '@health-dash/shared';
import { getRepository, type HealthRepository } from '../db/repository';
import { createAuthMiddleware, type AuthAppEnv } from '../middleware/auth';
import {
  createPerUserWebhookAuthMiddleware,
  type WebhookAppEnv,
} from '../middleware/webhookAuth';
import {
  normalizeGenericHealthSyncPayload,
  parseHealthAutoExportPayload,
} from '../services/healthSyncAdapters';

export interface CreateWebhookRoutesOptions {
  authMiddleware?: MiddlewareHandler<AuthAppEnv>;
}

async function syncEntriesBatch(
  repo: HealthRepository,
  userId: string,
  entries: AppleHealthWebhookPayload[],
  source: HealthSyncSource,
): Promise<HealthSyncBatchResponse> {
  const ordered = [...entries].sort((a, b) =>
    (a.recorded_date ?? '').localeCompare(b.recorded_date ?? ''),
  );
  const updatedDates: string[] = [];
  let updatedFieldsCount = 0;
  let latestDynamicTdee: number | null = null;
  let latestTargetCalories: number | null = null;
  let latestSyncedAt = new Date().toISOString();

  for (const entry of ordered) {
    const res = await repo.syncAppleHealth(userId, entry, source);
    updatedDates.push(res.recorded_date);
    updatedFieldsCount += res.updated_fields.length;
    latestDynamicTdee = res.dynamic_tdee;
    latestTargetCalories = res.target_calories;
    latestSyncedAt = res.synced_at;
  }

  return {
    ok: true,
    source,
    days_synced: ordered.length,
    updated_dates: Array.from(new Set(updatedDates)),
    updated_fields_count: updatedFieldsCount,
    latest_dynamic_tdee: latestDynamicTdee,
    latest_target_calories: latestTargetCalories,
    synced_at: latestSyncedAt,
  };
}

/**
 * Creates Hono routes for Apple Health, Health Auto Export, Android Health Connect,
 * Samsung Health batch import, and sync status inspection.
 */
export function createWebhookRoutes(
  resolveRepo: () => HealthRepository = getRepository,
  options?: CreateWebhookRoutesOptions,
) {
  const router = new Hono<AuthAppEnv & WebhookAppEnv>();
  const authMiddleware = options?.authMiddleware ?? createAuthMiddleware();

  router.post(
    '/apple-health',
    createPerUserWebhookAuthMiddleware(resolveRepo),
    async (c) => {
      let rawBody: unknown;
      try {
        rawBody = await c.req.json();
      } catch {
        return c.json({ error: 'Invalid JSON request body' }, 400);
      }

      const parsed = AppleHealthWebhookPayloadSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json(
          {
            error: 'Validation failed',
            details: parsed.error.flatten(),
          },
          400,
        );
      }

      const result = await resolveRepo().syncAppleHealth(
        c.get('webhookUserId'),
        parsed.data,
        'APPLE_HEALTH',
      );
      return c.json(result, 200);
    },
  );

  router.post(
    '/health-auto-export',
    createPerUserWebhookAuthMiddleware(resolveRepo),
    async (c) => {
      let rawBody: unknown;
      try {
        rawBody = await c.req.json();
      } catch {
        return c.json({ error: 'Invalid JSON request body' }, 400);
      }

      const entries = parseHealthAutoExportPayload(rawBody);
      if (entries.length === 0) {
        return c.json(
          {
            error:
              'No supported metrics found in Health Auto Export payload (expected data.metrics array).',
          },
          400,
        );
      }

      const summary = await syncEntriesBatch(
        resolveRepo(),
        c.get('webhookUserId'),
        entries.slice(-180),
        'HEALTH_AUTO_EXPORT',
      );
      return c.json(summary, 200);
    },
  );

  router.post(
    '/health-sync',
    createPerUserWebhookAuthMiddleware(resolveRepo),
    async (c) => {
      let rawBody: unknown;
      try {
        rawBody = await c.req.json();
      } catch {
        return c.json({ error: 'Invalid JSON request body' }, 400);
      }

      let normalized: { source: HealthSyncSource; entries: AppleHealthWebhookPayload[] };
      try {
        normalized = normalizeGenericHealthSyncPayload(rawBody);
      } catch (err) {
        return c.json(
          {
            error: err instanceof Error ? err.message : 'Validation failed',
          },
          400,
        );
      }

      const summary = await syncEntriesBatch(
        resolveRepo(),
        c.get('webhookUserId'),
        normalized.entries,
        normalized.source,
      );
      return c.json(summary, 200);
    },
  );

  router.post('/import-batch', authMiddleware, async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }

    const parsed = HealthSyncBatchImportSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: 'Validation failed',
          details: parsed.error.flatten(),
        },
        400,
      );
    }

    const summary = await syncEntriesBatch(
      resolveRepo(),
      c.get('userId'),
      parsed.data.entries,
      parsed.data.source,
    );
    return c.json(summary, 200);
  });

  router.get('/status', authMiddleware, async (c) => {
    const status = await resolveRepo().getAppleHealthSyncStatus(c.get('userId'));
    return c.json(status, 200);
  });

  return router;
}
