import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';

const MAX_SPREADSHEET_BYTES = 10 * 1024 * 1024; // 10MB safety cap
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isOle2BinaryXls(buffer: Buffer): boolean {
  if (buffer.length < 8) return false;
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return sig.every((b, idx) => buffer[idx] === b);
}

function detectCsvDelimiter(buffer: Buffer): string {
  const sample = buffer.subarray(0, 4096).toString('utf8');
  const firstLine = sample.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commas++;
      else if (ch === ';') semis++;
      else if (ch === '\t') tabs++;
    }
  }
  if (tabs > commas && tabs > semis) return '\t';
  if (semis > commas) return ';';
  return ',';
}

export function normalizeExcelCellValue(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text ?? '').join('').trim();
    }
    if ('result' in value) {
      return normalizeExcelCellValue((value as { result?: ExcelJS.CellValue }).result ?? null);
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text.trim();
    }
    if ('error' in value) {
      return '';
    }
  }
  return String(value).trim();
}

export async function parseSpreadsheetBuffer(
  buffer: Buffer,
  fileName: string
): Promise<{
  headers: string[];
  rows: Record<string, string>[];
}> {
  if (!buffer || buffer.length === 0) {
    throw new Error('Uploaded report is empty.');
  }
  if (buffer.length > MAX_SPREADSHEET_BYTES) {
    throw new Error('Uploaded spreadsheet exceeds 10MB safety limit.');
  }

  const ext = fileName.toLowerCase().split('.').pop() || '';
  if (!['csv', 'xlsx', 'xls'].includes(ext)) {
    throw new Error('Unsupported file format. Only CSV and XLSX partner reports are permitted.');
  }

  const workbook = new ExcelJS.Workbook();

  if (ext === 'xlsx') {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } else {
    if (ext === 'xls' && isOle2BinaryXls(buffer)) {
      throw new Error(
        'Legacy binary .xls format is disabled for security reasons. Please export or save the file as .xlsx or .csv.'
      );
    }
    const delimiter = detectCsvDelimiter(buffer);
    await workbook.csv.read(Readable.from(buffer), {
      parserOptions: { delimiter },
    });
  }

  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    throw new Error('Uploaded report contains no worksheets.');
  }

  const headerMap = new Map<number, string>();
  const headers: string[] = [];
  const rows: Record<string, string>[] = [];

  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (headers.length === 0) {
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const key = normalizeExcelCellValue(cell.value);
        if (!key || UNSAFE_KEYS.has(key)) return;
        headerMap.set(colNumber, key);
        headers.push(key);
      });
      return;
    }

    const rowObj: Record<string, string> = {};
    for (const h of headers) {
      rowObj[h] = '';
    }

    let hasAnyValue = false;
    for (const [colNumber, headerName] of headerMap.entries()) {
      const val = normalizeExcelCellValue(row.getCell(colNumber).value);
      if (val !== '') hasAnyValue = true;
      rowObj[headerName] = val;
    }

    if (hasAnyValue) {
      rows.push(rowObj);
    }
  });

  if (headers.length === 0 || rows.length === 0) {
    throw new Error('Uploaded report contains no data rows.');
  }

  return { headers, rows };
}

export function sanitizeSpreadsheetCell(value: unknown): string | number {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  const str = String(value);
  const trimmed = str.trim();
  // Preserve legitimate negative or positive numeric strings without formula prefixing
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return str;
  }
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

export async function buildSpreadsheetExportBuffer(params: {
  sheetName: string;
  headers: string[];
  rows: Array<Record<string, unknown>>;
  format: 'xlsx' | 'csv';
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(params.sheetName);

  ws.columns = params.headers.map((h) => ({
    header: h,
    key: h,
  }));

  for (const row of params.rows) {
    const safeRow: Record<string, string | number> = {};
    for (const h of params.headers) {
      if (UNSAFE_KEYS.has(h)) continue;
      safeRow[h] = sanitizeSpreadsheetCell(row[h]);
    }
    ws.addRow(safeRow);
  }

  if (params.format === 'xlsx') {
    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out);
  }

  const csvOut = await wb.csv.writeBuffer();
  return Buffer.from(csvOut);
}
