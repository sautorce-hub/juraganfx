import { and, eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import {
  auditLogs,
  brokerCommissions,
  brokers,
  importJobs,
  tradingAccounts,
} from '../../../db/schema.ts';
import { parseDec, formatDec, cmpDec } from '../../utils/decimal.ts';
import { parseSpreadsheetBuffer } from '../../utils/spreadsheet.ts';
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

export { parseSpreadsheetBuffer };

export async function previewPartnerReport(buffer: Buffer, fileName: string): Promise<ParsedImportPreview> {
  const { headers, rows } = await parseSpreadsheetBuffer(buffer, fileName);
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

  const { rows } = await parseSpreadsheetBuffer(params.buffer, params.fileName);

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

  try {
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
      const status: 'pending' | 'confirmed' | 'reversed' =
        rawStatus === 'reversed' ? 'reversed' : rawStatus === 'pending' ? 'pending' : 'confirmed';

      if (!accountNumber || !externalTxId || !rawComm) {
        failedRows++;
        errors.push({ row: rowNumber, error: 'Missing required accountNumber, externalTxId, or commissionUsd' });
        continue;
      }

      const volumeLots = formatDec(parseDec(rawVol || '0'));
      const commissionUsd = formatDec(parseDec(rawComm));

      // Negative or zero commissions and negative volumes are data
      // errors, not tradeable rows: reject them instead of crediting
      // negative cashback or dividing by a nonsense commission.
      if (cmpDec(volumeLots, '0') < 0 || cmpDec(commissionUsd, '0') <= 0) {
        failedRows++;
        errors.push({ row: rowNumber, error: 'volumeLots must be >= 0 and commissionUsd must be > 0' });
        continue;
      }

      // A mapped period-date column with an empty cell must fail the
      // row: defaulting it to today would misattribute the period.
      if (params.mapping.periodDate && !(row[params.mapping.periodDate] || '').trim()) {
        failedRows++;
        errors.push({ row: rowNumber, error: 'Missing periodDate value for mapped column' });
        continue;
      }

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
        // Corrections are NOT silently ignored: an already-imported
        // txId with different values is reported so an admin can
        // reconcile it with an adjustment (editing a credited
        // commission in place would corrupt paid cashback).
        const prev = existingComm[0];
        const differs =
          formatDec(parseDec(prev.volumeLots)) !== volumeLots ||
          formatDec(parseDec(prev.commissionUsd)) !== commissionUsd ||
          prev.symbol !== symbol ||
          prev.status !== status;
        if (differs) {
          errors.push({
            row: rowNumber,
            error: `Duplicate externalTxId ${externalTxId} already imported with different values (volume/commission/symbol/status) — skipped; use an admin adjustment for corrections`,
          });
        }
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
        .onConflictDoNothing()
        .returning();

      if (!insertedComm) {
        skippedRows++;
        continue;
      }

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

  } catch (err) {
    // An unexpected failure (e.g. DB outage) must not leave the job
    // stuck at 'pending': mark it failed with the cause.
    const fatalMsg = err instanceof Error ? err.message : 'Import crashed unexpectedly';
    await db
      .update(importJobs)
      .set({ status: 'failed', failedRows, errorReportJson: [...errors.slice(0, 200), { row: 0, error: fatalMsg }], completedAt: new Date() })
      .where(eq(importJobs.id, job.id));
    throw err;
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
