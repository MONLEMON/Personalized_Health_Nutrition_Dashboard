import {
  AppleHealthWebhookPayloadSchema,
  type AppleHealthWebhookPayload,
} from '@health-dash/shared';

export interface SamsungHealthParseResult {
  entries: AppleHealthWebhookPayload[];
  filesParsed: string[];
  warnings: string[];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

async function inflateDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(
      'Browser does not support DecompressionStream for .zip extraction. Please extract and upload the .csv files directly.',
    );
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Extracts `.csv` files from a ZIP archive using Central Directory headers + Web DecompressionStream.
 */
async function extractCsvFilesFromZip(
  fileBuffer: ArrayBuffer,
): Promise<Array<{ name: string; content: string }>> {
  const bytes = new Uint8Array(fileBuffer);
  const minEocdOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;

  for (let i = bytes.length - 22; i >= minEocdOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP file: missing Central Directory signature.');
  }

  const totalEntries = readUint16LE(bytes, eocdOffset + 10);
  const cdOffset = readUint32LE(bytes, eocdOffset + 16);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const results: Array<{ name: string; content: string }> = [];

  let cursor = cdOffset;
  for (let idx = 0; idx < totalEntries && cursor + 46 <= eocdOffset; idx++) {
    const sig = readUint32LE(bytes, cursor);
    if (sig !== 0x02014b50) {
      break;
    }

    const compressionMethod = readUint16LE(bytes, cursor + 10);
    const compressedSize = readUint32LE(bytes, cursor + 20);
    const fileNameLen = readUint16LE(bytes, cursor + 28);
    const extraLen = readUint16LE(bytes, cursor + 30);
    const commentLen = readUint16LE(bytes, cursor + 32);
    const localHeaderOffset = readUint32LE(bytes, cursor + 42);

    const fileName = decoder.decode(
      bytes.subarray(cursor + 46, cursor + 46 + fileNameLen),
    );
    cursor += 46 + fileNameLen + extraLen + commentLen;

    if (!fileName.toLowerCase().endsWith('.csv') || fileName.endsWith('/')) {
      continue;
    }
    if (localHeaderOffset + 30 > bytes.length) {
      continue;
    }
    if (readUint32LE(bytes, localHeaderOffset) !== 0x04034b50) {
      continue;
    }

    const localNameLen = readUint16LE(bytes, localHeaderOffset + 26);
    const localExtraLen = readUint16LE(bytes, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = Math.min(bytes.length, dataStart + compressedSize);
    const rawSlice = bytes.subarray(dataStart, dataEnd);

    if (compressionMethod === 0) {
      results.push({ name: fileName, content: decoder.decode(rawSlice) });
    } else if (compressionMethod === 8) {
      const inflated = await inflateDeflateRaw(rawSlice);
      results.push({ name: fileName, content: decoder.decode(inflated) });
    }
  }

  return results;
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function normalizeHeaderKey(raw: string): string {
  const cleaned = raw.replace(/^\uFEFF/, '').trim().toLowerCase();
  const dotIdx = cleaned.lastIndexOf('.');
  return dotIdx >= 0 ? cleaned.slice(dotIdx + 1) : cleaned;
}

function parseDateValue(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];

  const slashMatch = trimmed.match(/^(\d{4})\/(\d{2})\/(\d{2})/);
  if (slashMatch) return `${slashMatch[1]}-${slashMatch[2]}-${slashMatch[3]}`;

  if (/^\d{13}$/.test(trimmed)) {
    const ms = Number(trimmed);
    const dt = new Date(ms);
    if (!Number.isNaN(dt.getTime())) {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Bangkok',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(dt);
    }
  }

  return undefined;
}

function toNumber(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'null') return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function findColumnIndex(headers: string[], candidates: string[]): number {
  for (const cand of candidates) {
    const exact = headers.indexOf(cand);
    if (exact >= 0) return exact;
  }
  return -1;
}

function mergeCsvTextIntoMap(
  fileName: string,
  csvText: string,
  byDate: Map<string, Record<string, unknown>>,
): boolean {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length < 2) return false;

  // Samsung Health CSV files start with a metadata line (`com.samsung.health...`) above the column header row.
  const firstRowCells = parseCsvLine(lines[0]);
  const hasMetadataBanner =
    firstRowCells[0]?.toLowerCase().startsWith('com.samsung.') ||
    (lines.length >= 3 && firstRowCells.length <= 4 && parseCsvLine(lines[1]).length > firstRowCells.length);

  const headerLineIdx = hasMetadataBanner ? 1 : 0;
  if (headerLineIdx + 1 >= lines.length) return false;

  const headers = parseCsvLine(lines[headerLineIdx]).map(normalizeHeaderKey);
  const lowerFileName = fileName.toLowerCase();

  const dateCol = findColumnIndex(headers, [
    'recorded_date',
    'day_time',
    'start_time',
    'create_time',
    'update_time',
    'date',
  ]);
  if (dateCol < 0) return false;

  const weightCol = findColumnIndex(headers, ['weight', 'weight_kg']);
  const bodyFatCol = findColumnIndex(headers, ['body_fat', 'body_fat_pct', 'fat_percentage']);
  const muscleCol = findColumnIndex(headers, [
    'skeletal_muscle_mass',
    'skeletal_muscle',
    'skeletal_muscle_kg',
    'muscle_mass',
  ]);
  const activeCalCol = findColumnIndex(headers, [
    'active_calories',
    'active_calorie',
    'calorie',
    'calories',
  ]);
  const sleepDurCol = findColumnIndex(headers, ['sleep_duration', 'duration']);
  const sleepHrCol = findColumnIndex(headers, ['sleep_hours']);
  const rhrCol = findColumnIndex(headers, ['resting_hr', 'heart_rate', 'min']);

  const isSleepFile =
    lowerFileName.includes('sleep') || headers.includes('sleep_duration') || headers.includes('sleep_hours');
  const isHeartRateFile =
    lowerFileName.includes('heart_rate') || headers.includes('resting_hr');
  const isActivityFile =
    lowerFileName.includes('calories') ||
    lowerFileName.includes('activity') ||
    lowerFileName.includes('exercise');

  let matchedRows = 0;

  for (let r = headerLineIdx + 1; r < lines.length; r++) {
    const row = parseCsvLine(lines[r]);
    const date = parseDateValue(row[dateCol]);
    if (!date) continue;

    const existing = byDate.get(date) ?? { recorded_date: date };
    let rowHasMetric = false;

    if (weightCol >= 0) {
      const w = toNumber(row[weightCol]);
      if (w !== undefined && w >= 20 && w <= 400) {
        existing.weight_kg = Math.round(w * 100) / 100;
        rowHasMetric = true;
      }
    }

    if (bodyFatCol >= 0) {
      const bf = toNumber(row[bodyFatCol]);
      if (bf !== undefined && bf > 0 && bf <= 75) {
        existing.body_fat_pct = bf;
        rowHasMetric = true;
      }
    }

    if (muscleCol >= 0) {
      const m = toNumber(row[muscleCol]);
      if (m !== undefined && m >= 5 && m <= 150) {
        existing.skeletal_muscle_kg = Math.round(m * 100) / 100;
        rowHasMetric = true;
      }
    }

    if (activeCalCol >= 0 && (isActivityFile || headers.includes('active_calories') || headers.includes('active_calorie') || lowerFileName.includes('day_summary'))) {
      const kcal = toNumber(row[activeCalCol]);
      if (kcal !== undefined && kcal >= 0 && kcal <= 10000) {
        existing.active_calories = Math.round(kcal * 10) / 10;
        rowHasMetric = true;
      }
    }

    if (sleepHrCol >= 0) {
      const hrs = toNumber(row[sleepHrCol]);
      if (hrs !== undefined && hrs >= 0 && hrs <= 24) {
        existing.sleep_hours = Math.round(hrs * 100) / 100;
        rowHasMetric = true;
      }
    } else if (sleepDurCol >= 0 && isSleepFile) {
      const rawDur = toNumber(row[sleepDurCol]);
      if (rawDur !== undefined && rawDur >= 0) {
        let hrs = rawDur;
        if (rawDur > 10000) {
          hrs = rawDur / 3_600_000;
        } else if (rawDur > 24) {
          hrs = rawDur / 60;
        }
        if (hrs >= 0 && hrs <= 24) {
          existing.sleep_hours = Math.round(hrs * 100) / 100;
          rowHasMetric = true;
        }
      }
    }

    if (rhrCol >= 0 && (isHeartRateFile || headers.includes('resting_hr'))) {
      const hr = toNumber(row[rhrCol]);
      if (hr !== undefined && hr >= 25 && hr <= 220) {
        existing.resting_hr = Math.round(hr * 10) / 10;
        rowHasMetric = true;
      }
    }

    if (rowHasMetric) {
      byDate.set(date, existing);
      matchedRows++;
    }
  }

  return matchedRows > 0;
}

/**
 * Parses uploaded Samsung Health `.csv` or `.zip` export files completely in the browser
 * and returns merged, schema-validated daily payloads ready for `/api/webhooks/import-batch`.
 */
export async function parseSamsungHealthFiles(
  files: File[],
): Promise<SamsungHealthParseResult> {
  const byDate = new Map<string, Record<string, unknown>>();
  const filesParsed: string[] = [];
  const warnings: string[] = [];

  for (const file of files) {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.zip')) {
      const buf = await file.arrayBuffer();
      const innerCsvs = await extractCsvFilesFromZip(buf);
      if (innerCsvs.length === 0) {
        warnings.push(`${file.name}: no CSV files found inside archive.`);
        continue;
      }
      for (const inner of innerCsvs) {
        if (mergeCsvTextIntoMap(inner.name, inner.content, byDate)) {
          filesParsed.push(inner.name.split('/').pop() || inner.name);
        }
      }
    } else if (lowerName.endsWith('.csv') || file.type.includes('csv') || file.type === 'text/plain') {
      const text = await file.text();
      if (mergeCsvTextIntoMap(file.name, text, byDate)) {
        filesParsed.push(file.name);
      }
    } else {
      warnings.push(`${file.name}: unsupported file format (use .csv or .zip).`);
    }
  }

  const allEntries: AppleHealthWebhookPayload[] = [];
  const sortedDates = Array.from(byDate.keys()).sort();

  for (const date of sortedDates) {
    const validated = AppleHealthWebhookPayloadSchema.safeParse(byDate.get(date));
    if (validated.success) {
      allEntries.push(validated.data);
    }
  }

  let entries = allEntries;
  if (allEntries.length > 180) {
    entries = allEntries.slice(allEntries.length - 180);
    warnings.push(
      `Found ${allEntries.length} days; imported the most recent 180 days (${entries[0]?.recorded_date} to ${entries[entries.length - 1]?.recorded_date}).`,
    );
  }

  return { entries, filesParsed, warnings };
}
