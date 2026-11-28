import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BarcodeProductDTO,
  CreateNutritionLogInput,
  CreateSavedMealInput,
  LoggableMealType,
} from '@health-dash/shared';
import {
  AlertCircle,
  Camera,
  Check,
  Loader2,
  Package,
  Plus,
  ScanBarcode,
  Search,
  Sparkles,
  Star,
  StopCircle,
} from 'lucide-react';
import { lookupBarcodeProduct } from '../lib/api';

export interface BarcodeScannerPanelProps {
  onLogProduct: (input: CreateNutritionLogInput) => Promise<void>;
  onSaveFavorite?: (input: CreateSavedMealInput) => Promise<unknown>;
  onFallbackToAiLabel: (barcode?: string) => void;
  onCloseModal: () => void;
  busy?: boolean;
}

interface NativeBarcodeDetector {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
}

const SERVING_PRESETS = [0.5, 1, 1.5, 2];
const MEAL_TYPE_OPTIONS: Array<{ value: LoggableMealType; label: string }> = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'snack', label: 'Snack' },
];

function roundOne(val: number): number {
  return Math.round(val * 10) / 10;
}

export function BarcodeScannerPanel({
  onLogProduct,
  onSaveFavorite,
  onFallbackToAiLabel,
  onCloseModal,
  busy = false,
}: BarcodeScannerPanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const zxingControlsRef = useRef<{ stop: () => void } | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  const [scanning, setScanning] = useState(false);
  const [startingCamera, setStartingCamera] = useState(false);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [product, setProduct] = useState<BarcodeProductDTO | null>(null);
  const [multiplierStr, setMultiplierStr] = useState('1');
  const [mealType, setMealType] = useState<LoggableMealType>('snack');
  const [submitting, setSubmitting] = useState(false);
  const [savedFav, setSavedFav] = useState(false);
  const [savingFav, setSavingFav] = useState(false);

  const stopCamera = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (zxingControlsRef.current) {
      try {
        zxingControlsRef.current.stop();
      } catch {
        // ignore cleanup error
      }
      zxingControlsRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (isMountedRef.current) {
      setScanning(false);
      setStartingCamera(false);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  const handleLookupBarcode = useCallback(
    async (rawCode: string) => {
      const clean = rawCode.replace(/\s+/g, '');
      if (!/^\d{8,14}$/.test(clean)) {
        setError('Please enter a valid 8–14 digit numeric barcode.');
        return;
      }

      setError(null);
      setLookingUp(true);
      setSavedFav(false);
      try {
        const res = await lookupBarcodeProduct(clean);
        if (!isMountedRef.current) return;
        setProduct(res);
        setMultiplierStr('1');
      } catch (err) {
        if (!isMountedRef.current) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to look up barcode product.',
        );
      } finally {
        if (isMountedRef.current) {
          setLookingUp(false);
        }
      }
    },
    [],
  );

  const handleStartCamera = async () => {
    if (scanning || startingCamera) return;
    setError(null);
    setProduct(null);
    setStartingCamera(true);

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setStartingCamera(false);
      setError('Camera access is not available in this browser. Enter barcode manually below.');
      return;
    }

    const constraints: MediaStreamConstraints = {
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    };

    try {
      const DetectorCtor = (
        window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }
      ).BarcodeDetector;

      if (DetectorCtor && videoRef.current) {
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (!isMountedRef.current || !videoRef.current) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        streamRef.current = stream;
        videoRef.current.srcObject = stream;
        await videoRef.current.play();

        const detector = new DetectorCtor({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'],
        });

        setStartingCamera(false);
        setScanning(true);

        let busyDetect = false;
        pollTimerRef.current = window.setInterval(async () => {
          if (busyDetect || !videoRef.current) return;
          busyDetect = true;
          try {
            const barcodes = await detector.detect(videoRef.current);
            const match = barcodes.find(
              (b) => b.rawValue && /^\d{8,14}$/.test(b.rawValue.trim()),
            );
            if (match?.rawValue) {
              const code = match.rawValue.trim();
              stopCamera();
              setBarcodeInput(code);
              void handleLookupBarcode(code);
            }
          } catch {
            // keep scanning frames
          } finally {
            busyDetect = false;
          }
        }, 220);
        return;
      }

      // Lazy-load ZXing fallback for browsers without native BarcodeDetector (e.g. iOS Safari / Firefox)
      const { BrowserMultiFormatReader } = await import('@zxing/browser');
      if (!isMountedRef.current || !videoRef.current) {
        return;
      }

      const reader = new BrowserMultiFormatReader();
      let handled = false;
      const controls = await reader.decodeFromConstraints(
        constraints,
        videoRef.current,
        (result) => {
          if (handled || !result) return;
          const raw = result.getText().trim();
          if (/^\d{8,14}$/.test(raw)) {
            handled = true;
            stopCamera();
            setBarcodeInput(raw);
            void handleLookupBarcode(raw);
          }
        },
      );

      if (!isMountedRef.current) {
        controls.stop();
        return;
      }

      zxingControlsRef.current = controls;
      setStartingCamera(false);
      setScanning(true);
    } catch (err) {
      stopCamera();
      setError(
        err instanceof Error
          ? err.message
          : 'Could not start camera. Check camera permissions or type the barcode below.',
      );
    }
  };

  const multiplierNum = (() => {
    const n = Number(multiplierStr);
    return Number.isFinite(n) && n > 0 ? Math.min(20, Math.max(0.05, n)) : 1;
  })();

  const scaledCalories = product ? Math.round(product.calories * multiplierNum) : 0;
  const scaledProtein = product ? roundOne(product.proteinG * multiplierNum) : 0;
  const scaledCarbs = product ? roundOne(product.carbsG * multiplierNum) : 0;
  const scaledFat = product ? roundOne(product.fatG * multiplierNum) : 0;

  const formattedItemName = product
    ? `${product.brand ? `${product.brand} ` : ''}${product.productName}${
        multiplierNum !== 1 ? ` (${multiplierNum}× ${product.servingSizeLabel})` : ''
      }`.slice(0, 120)
    : '';

  const handleLogScannedProduct = async () => {
    if (!product?.found || submitting || busy) return;
    setSubmitting(true);
    setError(null);
    try {
      await onLogProduct({
        itemName: formattedItemName,
        mealType,
        calories: scaledCalories,
        proteinG: scaledProtein,
        carbsG: scaledCarbs,
        fatG: scaledFat,
      });
      stopCamera();
      onCloseModal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log scanned meal.');
    } finally {
      if (isMountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleSaveAsFavorite = async () => {
    if (!product?.found || !onSaveFavorite || savingFav || savedFav) return;
    setSavingFav(true);
    try {
      await onSaveFavorite({
        name: formattedItemName,
        defaultMealType: mealType,
        calories: scaledCalories,
        proteinG: scaledProtein,
        carbsG: scaledCarbs,
        fatG: scaledFat,
        servingNote: `${multiplierNum}× ${product.servingSizeLabel}`,
      });
      setSavedFav(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save favorite.');
    } finally {
      setSavingFav(false);
    }
  };

  return (
    <div className="min-w-0 space-y-4">
      {/* Camera Viewfinder */}
      <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#0A0C10]">
        <video
          ref={videoRef}
          playsInline
          muted
          className={`aspect-video w-full object-cover ${
            scanning ? 'block' : 'hidden'
          }`}
        />

        {!scanning ? (
          <div className="flex flex-col items-center justify-center px-4 py-6 text-center">
            <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-2xl border border-[#38BDF8]/30 bg-[#38BDF8]/12 text-[#38BDF8]">
              <ScanBarcode className="h-5 w-5" />
            </div>
            <p className="text-sm font-medium text-white">
              Scan 7-Eleven / Packaged Food Barcode
            </p>
            <p className="mt-1 max-w-xs text-xs text-slate-400">
              สแกนบาร์โค้ด EAN-13 / UPC หรือพิมพ์เลขด้านล่างเพื่อดึงข้อมูลโภชนาการจาก Open Food Facts
            </p>
            <button
              type="button"
              disabled={startingCamera || busy}
              onClick={() => void handleStartCamera()}
              className="mt-3.5 inline-flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-[#38BDF8] to-[#2EE6A6] px-4 py-2 text-xs font-bold text-[#081016] transition hover:brightness-110 disabled:opacity-60"
            >
              {startingCamera ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Starting Camera…</span>
                </>
              ) : (
                <>
                  <Camera className="h-4 w-4" />
                  <span>Start Camera Scan</span>
                </>
              )}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-[#0F131C]/90 px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2EE6A6]">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[#2EE6A6]" />
              Point camera at barcode…
            </span>
            <button
              type="button"
              onClick={stopCamera}
              className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-[#FF5C6C]/35 bg-[#FF5C6C]/15 px-3 py-1 text-xs font-semibold text-[#FF8A95]"
            >
              <StopCircle className="h-3.5 w-3.5" />
              <span>Stop</span>
            </button>
          </div>
        )}
      </div>

      {/* Manual Barcode Lookup Row */}
      <div className="flex min-w-0 items-center gap-2">
        <input
          type="text"
          inputMode="numeric"
          value={barcodeInput}
          onChange={(e) => setBarcodeInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleLookupBarcode(barcodeInput);
            }
          }}
          placeholder="Or type barcode e.g. 8851959132012"
          className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0A0C10]/90 px-3.5 py-2 text-base font-mono text-white placeholder:font-sans placeholder:text-slate-500 focus:border-[#38BDF8]/60 focus:outline-none sm:text-sm"
        />
        <button
          type="button"
          disabled={lookingUp || !barcodeInput.trim()}
          onClick={() => void handleLookupBarcode(barcodeInput)}
          className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border border-[#38BDF8]/35 bg-[#38BDF8]/15 px-3.5 py-2 text-xs font-semibold text-[#38BDF8] transition hover:bg-[#38BDF8]/25 disabled:opacity-50"
        >
          {lookingUp ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4" />
          )}
          <span>Lookup</span>
        </button>
      </div>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-2xl border border-[#FF5C6C]/35 bg-[#FF5C6C]/12 px-3.5 py-2.5 text-xs text-[#FF8A95]"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF5C6C]" />
          <span className="min-w-0 flex-1">{error}</span>
        </div>
      ) : null}

      {/* Product Found */}
      {product?.found ? (
        <div className="min-w-0 space-y-3 rounded-2xl border border-[#2EE6A6]/30 bg-[#0F131C]/90 p-3.5">
          <div className="flex min-w-0 items-start gap-3">
            {product.imageUrl ? (
              <img
                src={product.imageUrl}
                alt={product.productName}
                className="h-14 w-14 shrink-0 rounded-xl border border-white/10 bg-white object-contain p-1"
              />
            ) : (
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-slate-400">
                <Package className="h-6 w-6" />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {product.brand ? (
                  <span className="rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                    {product.brand}
                  </span>
                ) : null}
                <span className="rounded-full border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-2 py-0.5 text-[10px] font-medium text-[#38BDF8]">
                  Basis: {product.servingSizeLabel}
                </span>
              </div>
              <h3 className="mt-1 truncate text-sm font-semibold text-white">
                {product.productName}
              </h3>
              <p className="font-mono text-[11px] text-slate-500">{product.barcode}</p>
            </div>
          </div>

          {/* Serving Multiplier */}
          <div className="min-w-0">
            <span className="block text-[11px] font-medium text-slate-300">
              Serving Multiplier ({product.servingSizeLabel})
            </span>
            <div className="mt-1.5 grid grid-cols-5 gap-1.5">
              {SERVING_PRESETS.map((preset) => {
                const active = Math.abs(multiplierNum - preset) < 0.01;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setMultiplierStr(String(preset))}
                    className={`min-h-[40px] rounded-xl border text-xs font-semibold transition ${
                      active
                        ? 'border-[#2EE6A6]/60 bg-[#2EE6A6]/15 text-[#2EE6A6]'
                        : 'border-white/10 bg-[#0A0C10]/85 text-slate-300 hover:bg-white/[0.04]'
                    }`}
                  >
                    {preset}×
                  </button>
                );
              })}
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min={0.1}
                max={20}
                aria-label="Custom serving multiplier"
                value={multiplierStr}
                onChange={(e) => setMultiplierStr(e.target.value)}
                className="min-h-[40px] w-full min-w-0 rounded-xl border border-white/10 bg-[#0A0C10] px-2 text-center text-sm tabular-nums text-white focus:border-[#2EE6A6] focus:outline-none"
              />
            </div>
          </div>

          {/* Meal Slot */}
          <div className="grid grid-cols-4 gap-1.5">
            {MEAL_TYPE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setMealType(opt.value)}
                className={`min-h-[38px] rounded-xl border px-2 text-xs font-semibold transition ${
                  mealType === opt.value
                    ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#38BDF8]'
                    : 'border-white/10 bg-[#0A0C10]/80 text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Live Scaled Totals */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/5 bg-[#0A0C10]/80 px-3 py-2.5 text-xs">
            <span className="tabular-nums font-bold text-white">
              {scaledCalories} <span className="font-normal text-slate-400">kcal</span>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="tabular-nums rounded-md bg-[#2EE6A6]/10 px-2 py-0.5 font-semibold text-[#2EE6A6]">
                P {scaledProtein}g
              </span>
              <span className="tabular-nums rounded-md bg-[#38BDF8]/10 px-2 py-0.5 font-semibold text-[#38BDF8]">
                C {scaledCarbs}g
              </span>
              <span className="tabular-nums rounded-md bg-[#FBBF24]/10 px-2 py-0.5 font-semibold text-[#FBBF24]">
                F {scaledFat}g
              </span>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {onSaveFavorite ? (
              <button
                type="button"
                disabled={savingFav || savedFav}
                onClick={() => void handleSaveAsFavorite()}
                className={`inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                  savedFav
                    ? 'border-[#FFB020]/40 bg-[#FFB020]/15 text-[#FFB020]'
                    : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-[#FFB020]/40 hover:text-[#FFB020]'
                }`}
              >
                {savingFav ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : savedFav ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Star className="h-3.5 w-3.5" />
                )}
                <span>{savedFav ? 'Saved!' : 'Save Favorite'}</span>
              </button>
            ) : null}

            <button
              type="button"
              disabled={submitting || busy}
              onClick={() => void handleLogScannedProduct()}
              className="inline-flex min-h-[42px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[#2EE6A6] px-4 py-2 text-xs font-bold text-[#081016] transition hover:brightness-110 disabled:opacity-60"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              <span>+ Log Scanned Product</span>
            </button>
          </div>
        </div>
      ) : product && !product.found ? (
        <div className="rounded-2xl border border-[#FFB020]/30 bg-[#FFB020]/10 p-4 text-xs">
          <p className="font-semibold text-[#FFB020]">
            ไม่พบสินค้านี้ใน Open Food Facts ({product.barcode})
          </p>
          <p className="mt-1 text-slate-300">
            สินค้าท้องถิ่นหรือเมนู 7-Eleven บางตัวอาจยังไม่มีในฐานข้อมูลบาร์โค้ด — กดปุ่มด้านล่างเพื่อถ่ายรูปฉลากโภชนาการให้ AI อ่านได้ทันที
          </p>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onFallbackToAiLabel(product.barcode);
            }}
            className="mt-3 inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#2EE6A6] to-[#38BDF8] px-3.5 py-2 text-xs font-bold text-[#081016] transition hover:brightness-110"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>ถ่ายรูปฉลากให้ AI อ่าน</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
