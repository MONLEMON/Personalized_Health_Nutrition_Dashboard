import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type {
  AppleHealthWebhookPayload,
  SyncStatusDTO,
  WebhookKeyResponse,
  WebhookKeyStatusDTO,
} from '@health-dash/shared';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Upload,
  Watch,
  X,
} from 'lucide-react';
import {
  ApiError,
  generatePersonalWebhookKey,
  getApiBaseUrl,
  importHealthBatch,
  sendAppleHealthTestSync,
  sendGenericHealthSyncTest,
  sendHealthAutoExportTestSync,
} from '../lib/api';
import {
  parseSamsungHealthFiles,
  type SamsungHealthParseResult,
} from '../lib/samsungHealthImport';
import { BentoCard } from './BentoCard';

export interface AppleShortcutsCardProps {
  syncStatus: SyncStatusDTO;
  onSyncSuccess: () => Promise<void> | void;
  webhookKeyStatus?: WebhookKeyStatusDTO;
  onKeyGenerated?: () => Promise<void> | void;
  recordedDate?: string;
  onClose?: () => void;
  id?: string;
}

type PlatformTab = 'apple' | 'samsung' | 'android';
type AppleMethod = 'health_auto_export' | 'shortcuts';
type CopyTarget = 'url' | 'header' | 'json' | 'newKey';

function getBangkokTodayDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function formatBangkokTimestamp(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return isoTimestamp;
  }
  const datePart = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(parsed);
  const timePart = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(parsed);
  return `${datePart} · ${timePart} ICT`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }

  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

export function AppleShortcutsCard({
  syncStatus,
  onSyncSuccess,
  webhookKeyStatus,
  onKeyGenerated,
  recordedDate,
  onClose,
  id,
}: AppleShortcutsCardProps) {
  const apiKeyInputId = useId();
  const samsungFileInputId = useId();

  const [platformTab, setPlatformTab] = useState<PlatformTab>('apple');
  const [appleMethod, setAppleMethod] = useState<AppleMethod>('health_auto_export');

  const [apiKey, setApiKey] = useState<string>('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<CopyTarget | null>(null);
  const [generatingKey, setGeneratingKey] = useState(false);
  const [generatedKey, setGeneratedKey] = useState<WebhookKeyResponse | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Samsung Health CSV/ZIP importer states
  const [parsingSamsung, setParsingSamsung] = useState(false);
  const [importingSamsung, setImportingSamsung] = useState(false);
  const [samsungResult, setSamsungResult] = useState<SamsungHealthParseResult | null>(
    null,
  );
  const [samsungFeedback, setSamsungFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const effectiveDate = recordedDate || getBangkokTodayDate();
  const baseUrl = useMemo(() => getApiBaseUrl().replace(/\/+$/, ''), []);

  const activeEndpointUrl = useMemo(() => {
    if (platformTab === 'android') {
      return `${baseUrl}/api/webhooks/health-sync`;
    }
    return appleMethod === 'health_auto_export'
      ? `${baseUrl}/api/webhooks/health-auto-export`
      : `${baseUrl}/api/webhooks/apple-health`;
  }, [appleMethod, baseUrl, platformTab]);

  const appleShortcutsPayload = useMemo(
    () => ({
      recorded_date: effectiveDate,
      weight_kg: 74.8,
      body_fat_pct: 0.164,
      skeletal_muscle_kg: 35.7,
      resting_hr: 52,
      sleep_hours: 7.6,
      active_calories: 480,
    }),
    [effectiveDate],
  );

  const healthAutoExportPayload = useMemo(
    () => ({
      data: {
        metrics: [
          {
            name: 'weight_body_mass',
            units: 'kg',
            data: [{ date: `${effectiveDate} 07:30:00 +0700`, qty: 74.8 }],
          },
          {
            name: 'active_energy',
            units: 'kcal',
            data: [{ date: `${effectiveDate} 20:00:00 +0700`, qty: 480 }],
          },
          {
            name: 'sleep_analysis',
            units: 'hr',
            data: [{ date: `${effectiveDate} 07:00:00 +0700`, asleep: 7.6 }],
          },
          {
            name: 'resting_heart_rate',
            units: 'bpm',
            data: [{ date: `${effectiveDate} 07:00:00 +0700`, qty: 52 }],
          },
        ],
      },
    }),
    [effectiveDate],
  );

  const androidGenericPayload = useMemo(
    () => ({
      source: 'HEALTH_CONNECT',
      recordedDate: effectiveDate,
      weightKg: 74.8,
      bodyFatPct: 16.4,
      sleepHours: 7.6,
      restingHr: 52,
      activeCalories: 480,
    }),
    [effectiveDate],
  );

  const activeSampleJson = useMemo(() => {
    if (platformTab === 'android') {
      return JSON.stringify(androidGenericPayload, null, 2);
    }
    if (appleMethod === 'health_auto_export') {
      return JSON.stringify(healthAutoExportPayload, null, 2);
    }
    return JSON.stringify(appleShortcutsPayload, null, 2);
  }, [
    androidGenericPayload,
    appleMethod,
    appleShortcutsPayload,
    healthAutoExportPayload,
    platformTab,
  ]);

  const savedKeyConfigured = Boolean(webhookKeyStatus?.configured || generatedKey);
  const savedKeyLabel = generatedKey
    ? generatedKey.masked_key
    : webhookKeyStatus?.configured
      ? webhookKeyStatus.masked_key ??
        (webhookKeyStatus.prefix ? `${webhookKeyStatus.prefix}••••••••` : 'hk_live_••••••••')
      : 'No personal key generated yet';

  const headerSnippetPreview = apiKey.trim()
    ? `X-API-Key: ${
        showApiKey ? apiKey.trim() : `${apiKey.trim().slice(0, 12)}••••••••`
      }`
    : savedKeyConfigured
      ? `X-API-Key: ${savedKeyLabel}`
      : 'X-API-Key: <your-personal-webhook-key>';
  const headerSnippetToCopy = `X-API-Key: ${apiKey.trim() || '<your-personal-webhook-key>'}`;

  const handleCopy = async (target: CopyTarget, text: string) => {
    const copied = await copyTextToClipboard(text);
    if (!copied) return;

    setCopiedTarget(target);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedTarget(null);
      copyTimerRef.current = null;
    }, 2000);
  };

  const handleGenerateKey = async () => {
    setGeneratingKey(true);
    setKeyError(null);
    setSyncFeedback(null);

    try {
      const response = await generatePersonalWebhookKey();
      setGeneratedKey(response);
      setApiKey(response.api_key);
      await onKeyGenerated?.();
    } catch (err) {
      setKeyError(
        err instanceof Error ? err.message : 'Failed to generate personal webhook key',
      );
    } finally {
      setGeneratingKey(false);
    }
  };

  const handleSendTestSync = async () => {
    if (!apiKey.trim()) {
      setSyncFeedback({
        type: 'error',
        message: 'Generate or paste your personal hk_live_... webhook key above first.',
      });
      return;
    }

    setSending(true);
    setSyncFeedback(null);

    try {
      if (platformTab === 'android') {
        const res = await sendGenericHealthSyncTest(apiKey.trim(), androidGenericPayload);
        setSyncFeedback({
          type: 'success',
          message: `Synced ${res.days_synced} day via Health Connect · TDEE: ${res.latest_dynamic_tdee?.toLocaleString() ?? '—'} kcal`,
        });
      } else if (appleMethod === 'health_auto_export') {
        const res = await sendHealthAutoExportTestSync(
          apiKey.trim(),
          healthAutoExportPayload,
        );
        setSyncFeedback({
          type: 'success',
          message: `Synced ${res.days_synced} day via Health Auto Export · TDEE: ${res.latest_dynamic_tdee?.toLocaleString() ?? '—'} kcal`,
        });
      } else {
        const response = await sendAppleHealthTestSync(
          apiKey.trim(),
          appleShortcutsPayload,
        );
        const updatedLabel =
          response.updated_fields.length > 0
            ? response.updated_fields.join(', ')
            : 'no changes';
        setSyncFeedback({
          type: 'success',
          message: `Synced • Dynamic TDEE: ${response.dynamic_tdee.toLocaleString()} kcal · Updated: ${updatedLabel}`,
        });
      }

      await onSyncSuccess();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSyncFeedback({
          type: 'error',
          message:
            '401 Unauthorized — Generate or paste your personal hk_live_... webhook key above.',
        });
      } else {
        setSyncFeedback({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Failed to send test sync to health webhook',
        });
      }
    } finally {
      setSending(false);
    }
  };

  const handleSamsungFileSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = '';

    setParsingSamsung(true);
    setSamsungFeedback(null);
    setSamsungResult(null);

    try {
      const parsed = await parseSamsungHealthFiles(files);
      setSamsungResult(parsed);
      if (parsed.entries.length === 0) {
        setSamsungFeedback({
          type: 'error',
          message:
            parsed.warnings[0] ??
            'No recognized Samsung Health metrics (weight, active calories, sleep, or RHR) found in the selected file(s).',
        });
      }
    } catch (err) {
      setSamsungFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to parse Samsung Health export file.',
      });
    } finally {
      setParsingSamsung(false);
    }
  };

  const handleImportSamsungEntries = async () => {
    if (!samsungResult || samsungResult.entries.length === 0 || importingSamsung) return;
    setImportingSamsung(true);
    setSamsungFeedback(null);

    try {
      const res = await importHealthBatch({
        source: 'SAMSUNG_HEALTH',
        entries: samsungResult.entries as AppleHealthWebhookPayload[],
      });
      setSamsungFeedback({
        type: 'success',
        message: `Imported ${res.days_synced} days (${res.updated_fields_count} data points) from Samsung Health!`,
      });
      await onSyncSuccess();
    } catch (err) {
      setSamsungFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to import Samsung Health batch.',
      });
    } finally {
      setImportingSamsung(false);
    }
  };

  const detectedSamsungMetrics = useMemo(() => {
    if (!samsungResult) return [];
    const fields = new Set<string>();
    for (const e of samsungResult.entries) {
      if (e.weight_kg !== undefined) fields.add('weight');
      if (e.body_fat_pct !== undefined) fields.add('body_fat');
      if (e.skeletal_muscle_kg !== undefined) fields.add('muscle');
      if (e.active_calories !== undefined) fields.add('active_kcal');
      if (e.sleep_hours !== undefined) fields.add('sleep');
      if (e.resting_hr !== undefined) fields.add('resting_hr');
    }
    return Array.from(fields);
  }, [samsungResult]);

  const isSynced = syncStatus.status === 'SUCCESS' && syncStatus.last_synced_at !== null;

  return (
    <div id={id} className="min-w-0 scroll-mt-4">
      <BentoCard
        title="Health Sync 2.0 (Apple & Samsung)"
        subtitle="iOS Health Auto Export, Shortcuts, Samsung Health & Health Connect"
        icon={<Smartphone className="h-4 w-4 text-[#2EE6A6]" />}
        accentGlow="mint"
        headerRight={
          <div className="flex items-center gap-1.5 sm:gap-2">
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                isSynced
                  ? 'border-[#2EE6A6]/25 bg-[#2EE6A6]/10 text-[#2EE6A6]'
                  : 'border-white/10 bg-white/[0.04] text-slate-400'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  isSynced ? 'bg-[#2EE6A6]' : 'bg-slate-500'
                }`}
              />
              {isSynced ? 'Connected' : 'Ready'}
            </span>

            {onClose ? (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Health Sync modal"
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </div>
        }
      >
        <div className="min-w-0 space-y-4">
          {/* Current Sync Status Summary */}
          <div className="min-w-0 rounded-2xl border border-white/5 bg-[#0F131C]/80 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-400">Last synced</span>
              <span className="tabular-nums font-semibold text-white">
                {syncStatus.status === 'SUCCESS' && syncStatus.last_synced_at
                  ? formatBangkokTimestamp(syncStatus.last_synced_at)
                  : 'Never'}
              </span>
            </div>

            {syncStatus.synced_fields.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {syncStatus.synced_fields.map((field) => (
                  <span
                    key={field}
                    className="max-w-full break-all rounded-full border border-[#2EE6A6]/20 bg-[#2EE6A6]/10 px-2 py-0.5 font-mono text-[11px] text-[#2EE6A6]"
                  >
                    {field}
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-1.5 text-[11px] text-slate-500">
                No sync recorded yet. Choose Apple, Samsung Health, or Android Health Connect below.
              </p>
            )}
          </div>

          {/* 3-Platform Switcher */}
          <div className="grid grid-cols-3 gap-1 rounded-2xl border border-white/10 bg-[#0A0C10]/85 p-1">
            <button
              type="button"
              onClick={() => {
                setPlatformTab('apple');
                setSyncFeedback(null);
              }}
              className={`flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold transition ${
                platformTab === 'apple'
                  ? 'bg-[#2EE6A6] text-[#081016] shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Watch className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Apple iOS</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPlatformTab('samsung');
                setSyncFeedback(null);
              }}
              className={`flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold transition ${
                platformTab === 'samsung'
                  ? 'bg-[#38BDF8] text-[#081016] shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <FileSpreadsheet className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Samsung</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPlatformTab('android');
                setSyncFeedback(null);
              }}
              className={`flex min-h-[42px] min-w-0 items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-semibold transition ${
                platformTab === 'android'
                  ? 'bg-[#FFB020] text-[#081016] shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Smartphone className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Health Connect</span>
            </button>
          </div>

          {platformTab === 'samsung' ? (
            /* SAMSUNG HEALTH CSV/ZIP IMPORTER */
            <div className="min-w-0 space-y-3.5 rounded-2xl border border-[#38BDF8]/20 bg-[#0F131C]/80 p-3.5">
              <div className="space-y-1">
                <h3 className="text-xs font-semibold text-white">
                  Import Samsung Health Export (.csv / .zip)
                </h3>
                <p className="text-[11px] leading-relaxed text-slate-400">
                  เปิดแอป Samsung Health บนมือถือ →{' '}
                  <span className="text-slate-200">Settings → Download personal data</span>{' '}
                  แล้วเลือกไฟล์ <code className="text-[#38BDF8]">.zip</code> หรือไฟล์{' '}
                  <code className="text-[#38BDF8]">.csv</code> (น้ำหนัก, เปอร์เซ็นต์ไขมัน, การนอน, ชีพจรพัก, แคลอรี่) มาอัปโหลดที่นี่ ระบบประมวลผลในเครื่องก่อนส่งเฉพาะสรุปรายวัน
                </p>
              </div>

              <div>
                <input
                  id={samsungFileInputId}
                  type="file"
                  accept=".csv,.zip,text/csv,application/zip"
                  multiple
                  onChange={(e) => void handleSamsungFileSelect(e)}
                  disabled={parsingSamsung || importingSamsung}
                  className="sr-only"
                />
                <label
                  htmlFor={samsungFileInputId}
                  className={`flex min-h-[52px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border border-dashed border-[#38BDF8]/40 bg-[#38BDF8]/8 px-4 py-3 text-xs font-semibold text-[#38BDF8] transition hover:bg-[#38BDF8]/15 ${
                    parsingSamsung ? 'pointer-events-none opacity-60' : ''
                  }`}
                >
                  {parsingSamsung ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Reading Samsung Health files…</span>
                    </>
                  ) : (
                    <>
                      <Upload className="h-4 w-4 shrink-0" />
                      <span>Select Samsung Health .CSV or .ZIP</span>
                    </>
                  )}
                </label>
              </div>

              {samsungResult && samsungResult.entries.length > 0 ? (
                <div className="min-w-0 space-y-2.5 rounded-2xl border border-white/10 bg-[#0A0C10]/85 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[#2EE6A6]">
                      Ready to import {samsungResult.entries.length} days
                    </span>
                    <span className="tabular-nums text-[11px] text-slate-400">
                      {samsungResult.entries[0]?.recorded_date} →{' '}
                      {samsungResult.entries[samsungResult.entries.length - 1]?.recorded_date}
                    </span>
                  </div>

                  {detectedSamsungMetrics.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {detectedSamsungMetrics.map((m) => (
                        <span
                          key={m}
                          className="rounded-full border border-[#38BDF8]/25 bg-[#38BDF8]/10 px-2 py-0.5 font-mono text-[10px] text-[#38BDF8]"
                        >
                          {m}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {samsungResult.warnings.length > 0 ? (
                    <p className="text-[11px] text-[#FFB020]">
                      {samsungResult.warnings.join(' ')}
                    </p>
                  ) : null}

                  <button
                    type="button"
                    disabled={importingSamsung}
                    onClick={() => void handleImportSamsungEntries()}
                    className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#38BDF8] px-4 py-2 text-xs font-bold text-[#081016] transition hover:brightness-110 disabled:opacity-60"
                  >
                    {importingSamsung ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Importing {samsungResult.entries.length} days…</span>
                      </>
                    ) : (
                      <>
                        <Upload className="h-4 w-4" />
                        <span>Import to VitalPulse</span>
                      </>
                    )}
                  </button>
                </div>
              ) : null}

              {samsungFeedback ? (
                <div
                  role={samsungFeedback.type === 'error' ? 'alert' : 'status'}
                  className={`flex items-start gap-2 rounded-2xl border px-3.5 py-3 text-xs ${
                    samsungFeedback.type === 'success'
                      ? 'border-[#2EE6A6]/30 bg-[#2EE6A6]/12 text-[#2EE6A6]'
                      : 'border-[#FF5C6C]/30 bg-[#FF5C6C]/12 text-[#FF8A95]'
                  }`}
                >
                  {samsungFeedback.type === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#2EE6A6]" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF5C6C]" />
                  )}
                  <span className="min-w-0 flex-1 break-words font-medium leading-relaxed">
                    {samsungFeedback.message}
                  </span>
                </div>
              ) : null}
            </div>
          ) : (
            /* APPLE IOS / ANDROID HEALTH CONNECT WEBHOOK SETUP */
            <>
              {platformTab === 'apple' ? (
                <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#0F131C]/80 p-1">
                  <button
                    type="button"
                    onClick={() => setAppleMethod('health_auto_export')}
                    className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition ${
                      appleMethod === 'health_auto_export'
                        ? 'bg-[#2EE6A6]/20 text-[#2EE6A6] border border-[#2EE6A6]/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Health Auto Export (Auto)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAppleMethod('shortcuts')}
                    className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition ${
                      appleMethod === 'shortcuts'
                        ? 'bg-[#2EE6A6]/20 text-[#2EE6A6] border border-[#2EE6A6]/40'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Apple Shortcuts (Free)
                  </button>
                </div>
              ) : (
                <div className="rounded-2xl border border-[#FFB020]/25 bg-[#FFB020]/8 px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-300">
                  <strong className="text-[#FFB020]">Android Setup:</strong> เปิด{' '}
                  <code className="text-white">Samsung Health → Settings → Health Connect</code>{' '}
                  แล้วใช้ Tasker / HTTP Shortcuts ยิง POST JSON มาที่ URL ด้านล่างพร้อม Header{' '}
                  <code className="text-white">X-API-Key</code>
                </div>
              )}

              {/* Personal Per-User Webhook Key Manager */}
              <div className="min-w-0 space-y-2.5 rounded-2xl border border-white/5 bg-[#0F131C]/80 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-[#2EE6A6]" />
                    <span>Personal API Key</span>
                  </div>
                  <span
                    className={`inline-flex max-w-full items-center gap-1.5 truncate rounded-full border px-2.5 py-0.5 font-mono text-[11px] ${
                      savedKeyConfigured
                        ? 'border-[#2EE6A6]/25 bg-[#2EE6A6]/10 text-[#2EE6A6]'
                        : 'border-white/10 bg-white/[0.04] text-slate-400'
                    }`}
                  >
                    {savedKeyLabel}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => void handleGenerateKey()}
                  disabled={generatingKey}
                  className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#2EE6A6]/35 bg-[#2EE6A6]/12 px-4 py-2 text-xs font-bold text-[#2EE6A6] transition hover:bg-[#2EE6A6]/20 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {generatingKey ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Generating Personal Key…</span>
                    </>
                  ) : savedKeyConfigured ? (
                    <>
                      <RefreshCw className="h-4 w-4" />
                      <span>Regenerate API Key</span>
                    </>
                  ) : (
                    <>
                      <KeyRound className="h-4 w-4" />
                      <span>Generate Personal API Key</span>
                    </>
                  )}
                </button>

                {keyError ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-xl border border-[#FF5C6C]/30 bg-[#FF5C6C]/12 px-3 py-2 text-xs text-[#FF8A95]"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF5C6C]" />
                    <span className="min-w-0 flex-1 break-words">{keyError}</span>
                  </div>
                ) : null}

                {generatedKey ? (
                  <div className="min-w-0 space-y-2.5 rounded-2xl border border-[#2EE6A6]/40 bg-[#2EE6A6]/10 p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[#2EE6A6]">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span className="min-w-0 break-words">
                          Displayed once only — copy this key into your sync app
                        </span>
                      </div>
                    </div>

                    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-stretch">
                      <div className="flex min-w-0 flex-1 items-center rounded-xl border border-[#2EE6A6]/30 bg-[#0A0C10] px-3 py-2">
                        <code className="break-all font-mono text-xs text-white">
                          {generatedKey.api_key}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopy('newKey', generatedKey.api_key)}
                        className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[#2EE6A6] px-3.5 py-2 text-xs font-bold text-[#081016] transition hover:brightness-110 active:scale-[0.98]"
                      >
                        {copiedTarget === 'newKey' ? (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            <span>Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            <span>Copy Key</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* 1. Webhook URL */}
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
                  <Link2 className="h-3.5 w-3.5 shrink-0 text-[#38BDF8]" />
                  <span>Webhook URL</span>
                </div>
                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-stretch">
                  <div className="flex min-w-0 flex-1 items-center rounded-xl border border-white/10 bg-[#0A0C10] px-3 py-2.5">
                    <code className="break-all font-mono text-xs text-slate-200">
                      <span className="mr-1.5 font-semibold text-[#2EE6A6]">POST</span>
                      {activeEndpointUrl}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy('url', activeEndpointUrl)}
                    className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/10 active:scale-[0.98]"
                  >
                    {copiedTarget === 'url' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#2EE6A6]" />
                        <span className="text-[#2EE6A6]">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* 2. Header (X-API-Key) */}
              <div className="min-w-0 space-y-2">
                <label
                  htmlFor={apiKeyInputId}
                  className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                >
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-[#FFB020]" />
                  <span>Header (X-API-Key)</span>
                </label>

                <div className="flex min-w-0 items-center gap-2">
                  <div className="relative min-w-0 flex-1">
                    <input
                      id={apiKeyInputId}
                      type={showApiKey ? 'text' : 'password'}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="Paste your hk_live_... personal webhook key"
                      autoComplete="off"
                      spellCheck={false}
                      className="min-h-[44px] w-full min-w-0 max-w-full rounded-xl border border-white/10 bg-[#0A0C10] py-2 pr-11 pl-3 font-mono text-base text-white outline-none transition placeholder:font-sans placeholder:text-slate-500 focus:border-[#2EE6A6] sm:text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowApiKey((prev) => !prev)}
                      aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                      className="absolute inset-y-0 right-0 flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center text-slate-400 transition hover:text-white"
                    >
                      {showApiKey ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-stretch">
                  <div className="flex min-w-0 flex-1 items-center rounded-xl border border-white/10 bg-[#0A0C10] px-3 py-2.5">
                    <code className="break-all font-mono text-xs text-slate-300">
                      {headerSnippetPreview}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy('header', headerSnippetToCopy)}
                    className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/10 active:scale-[0.98]"
                  >
                    {copiedTarget === 'header' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#2EE6A6]" />
                        <span className="text-[#2EE6A6]">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy Header</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* 3. Sample JSON Payload */}
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-300">
                    Sample JSON Payload
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy('json', activeSampleJson)}
                    className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/10 active:scale-[0.98]"
                  >
                    {copiedTarget === 'json' ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#2EE6A6]" />
                        <span className="text-[#2EE6A6]">Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy JSON</span>
                      </>
                    )}
                  </button>
                </div>

                <pre className="max-w-full overflow-x-auto rounded-2xl border border-white/10 bg-[#0A0C10] p-3.5 font-mono text-xs leading-relaxed text-slate-200">
                  {activeSampleJson}
                </pre>

                <p className="text-[11px] leading-relaxed text-slate-400">
                  Supports partial fields safely without overwriting existing records, converts{' '}
                  <code className="text-slate-300">lb/kJ</code> automatically, and normalizes{' '}
                  <code className="text-slate-300">0–1</code> fat ratios to percentages.
                </p>
              </div>

              {/* Feedback Banner */}
              {syncFeedback ? (
                <div
                  role={syncFeedback.type === 'error' ? 'alert' : 'status'}
                  className={`flex items-start gap-2 rounded-2xl border px-3.5 py-3 text-xs ${
                    syncFeedback.type === 'success'
                      ? 'border-[#2EE6A6]/30 bg-[#2EE6A6]/12 text-[#2EE6A6]'
                      : 'border-[#FF5C6C]/30 bg-[#FF5C6C]/12 text-[#FF8A95]'
                  }`}
                >
                  {syncFeedback.type === 'success' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#2EE6A6]" />
                  ) : (
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF5C6C]" />
                  )}
                  <span className="min-w-0 flex-1 break-words font-medium leading-relaxed">
                    {syncFeedback.message}
                  </span>
                </div>
              ) : null}

              {/* 4. Send Test Sync Action */}
              <button
                type="button"
                onClick={() => void handleSendTestSync()}
                disabled={sending}
                className="inline-flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[#2EE6A6] px-4 py-2.5 text-sm font-bold text-[#081016] transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 sm:text-xs"
              >
                {sending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Sending Test Sync…</span>
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" />
                    <span>Send Test Sync</span>
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </BentoCard>
    </div>
  );
}
