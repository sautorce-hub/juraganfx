import { and, eq } from 'drizzle-orm';
import * as XLSX from 'xlsx';
import { db } from '../../../db/index.ts';
import {
  auditLogs,
  brokerCommissions,
  brokers,
  importJobs,
  tradingAccounts,
} from '../../../db/schema.ts';
import { parseDec, formatDec } from '../../utils/decimal.ts';
import { processVerifiedBrokerCommission } from '../cashbackEngine.ts';

export interface ImportColumnMapping {
  accountNumber: string;
  externalTxId: string;
  symbol?: string;
  volumeLots: string;
  commissionUsd: string;
  periodDate?: string;
  status?: string;
}

export interface ParsedImportPreview {
  headers: string[];
  totalRows: number;
  previewRows: Record<string, string>[];
}

export function parseSpreadsheetBuffer(buffer: Buffer, fileName: string): {
  headers: string[];
  rows: Record<string, string>[];
} {
  const ext = fileName.toLowerCase().split('.').pop() || '';
  if (!['csv', 'xlsx', 'xls'].includes(ext)) {
    throw new Error('Unsupported file format. Only CSV, XLSX, and XLS partner reports are permitted.');
  }

  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('Uploaded report contains no worksheets.');
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  if (rawRows.length === 0) {
    throw new Error('Uploaded report contains no data rows.');
  }

  const headers = Object.keys(rawRows[0]).map((h) => h.trim());
  const rows = rawRows.map((row) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k.trim()] = String(v ?? '').trim();
    }
    return out;
  });

  return { headers, rows };
}

export async function previewPartnerReport(buffer: Buffer, fileName: string): Promise<ParsedImportPreview> {
  const { headers, rows } = parseSpreadsheetBuffer(buffer, fileName);
  return {
    headers,
    totalRows: rows.length,
    previewRows: rows.slice(0, 10),
  };
}

export async function commitPartnerReportImport(params: {
  brokerCode: string;
  fileName: string;
  buffer: Buffer;
  mapping: ImportColumnMapping;
  adminId: number;
}) {
  const [broker] = await db.select().from(brokers).where(eq(brokers.code, params.brokerCode));
  if (!broker) {
    throw new Error(`Unknown broker code: ${params.brokerCode}`);
  }

  const { rows } = parseSpreadsheetBuffer(params.buffer, params.fileName);

  const [job] = await db
    .insert(importJobs)
    .values({
      brokerCode: params.brokerCode,
      fileName: params.fileName,
      uploadedByAdminId: params.adminId,
      totalRows: rows.length,
      status: 'pending',
    })
    .returning();

  let processedRows = 0;
  let skippedRows = 0;
  let failedRows = 0;
  const errors: Array<{ row: number; error: string }> = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const rowNumber = idx + 2; // 1-based + header
    const row = rows[idx];

    try {
      const accountNumber = (row[params.mapping.accountNumber] || '').trim();
      const externalTxId = (row[params.mapping.externalTxId] || '').trim();
      const rawVol = (row[params.mapping.volumeLots] || '0').replace(/,/g, '').trim();
      const rawComm = (row[params.mapping.commissionUsd] || '').replace(/[$,\s]/g, '').trim();
      const symbol = params.mapping.symbol ? (row[params.mapping.symbol] || 'UNKNOWN').trim() : 'UNKNOWN';
      const periodDate = params.mapping.periodDate
        ? (row[params.mapping.periodDate] || new Date().toISOString().slice(0, 10)).trim()
        : new Date().toISOString().slice(0, 10);
      const rawStatus = params.mapping.status ? (row[params.mapping.status] || 'confirmed').toLowerCase() : 'confirmed';

      if (!accountNumber || !externalTxId || !rawComm) {
        failedRows++;
        errors.push({ row: rowNumber, error: 'Missing required accountNumber, externalTxId, or commissionUsd' });
        continue;
      }

      const volumeLots = formatDec(parseDec(rawVol || '0'));
      const commissionUsd = formatDec(parseDec(rawComm));

      // Duplicate detection
      const existingComm = await db
        .select()
        .from(brokerCommissions)
        .where(
          and(
            eq(brokerCommissions.brokerId, broker.id),
            eq(brokerCommissions.externalTxId, externalTxId)
          )
        );
      if (existingComm.length > 0) {
        skippedRows++;
        continue;
      }

      // Account ownership validation
      const [acct] = await db
        .select()
        .from(tradingAccounts)
        .where(
          and(
            eq(tradingAccounts.brokerId, broker.id),
            eq(tradingAccounts.accountNumber, accountNumber)
          )
        );

      if (!acct || acct.status !== 'verified' || !acct.partnerNetworkVerified) {
        failedRows++;
        errors.push({
          row: rowNumber,
          error: `Account ${accountNumber} is not registered & verified under Juragan FX partner network`,
        });
        continue;
      }

      const status: 'pending' | 'confirmed' | 'reversed' =
        rawStatus === 'reversed' ? 'reversed' : rawStatus === 'pending' ? 'pending' : 'confirmed';

      const [insertedComm] = await db
        .insert(brokerCommissions)
        .values({
          brokerId: broker.id,
          tradingAccountId: acct.id,
          accountNumber,
          externalTxId,
          symbol,
          volumeLots,
          commissionUsd,
          status,
          periodDate,
          sourceType: 'csv_import',
          importJobId: job.id,
        })
        .returning();

      await processVerifiedBrokerCommission(insertedComm.id);
      processedRows++;
    } catch (err) {
      failedRows++;
      errors.push({
        row: rowNumber,
        error: err instanceof Error ? err.message : 'Row processing error',
      });
    }
  }

  const finalStatus =
    failedRows === 0 ? 'completed' : processedRows > 0 ? 'partial' : 'failed';

  const [updatedJob] = await db
    .update(importJobs)
    .set({
      processedRows,
      skippedRows,
      failedRows,
      status: finalStatus,
      errorReportJson: errors.slice(0, 200),
      completedAt: new Date(),
    })
    .where(eq(importJobs.id, job.id))
    .returning();

  await db.insert(auditLogs).values({
    actorType: 'admin',
    actorId: String(params.adminId),
    action: 'partner_report_import',
    resourceType: 'import_job',
    resourceId: String(job.id),
    detailsJson: {
      brokerCode: params.brokerCode,
      fileName: params.fileName,
      totalRows: rows.length,
      processedRows,
      skippedRows,
      failedRows,
      status: finalStatus,
    },
  });

  return updatedJob;
}
