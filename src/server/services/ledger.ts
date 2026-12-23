import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  ledgerEntries,
  paymentMethods,
  userPaymentAccounts,
  wallets,
  withdrawals,
  withdrawalStatusHistory,
} from '../../db/schema.ts';
import { addDec, cmpDec, formatDec2, mulDec, parseDec, pctDec, subDec } from '../utils/decimal.ts';

export class LedgerError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export type DbOrTx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

export async function ensureWalletTx(tx: DbOrTx, userId: number) {
  const existing = await tx.select().from(wallets).where(eq(wallets.userId, userId));
  if (existing.length > 0) return existing[0];
  const [created] = await tx
    .insert(wallets)
    .values({
      userId,
      availableBalance: '0.000000',
      pendingBalance: '0.000000',
      reservedBalance: '0.000000',
      lifetimeCashback: '0.000000',
      totalWithdrawn: '0.000000',
      currency: 'USD',
    })
    .onConflictDoNothing({ target: wallets.userId })
    .returning();
  if (created) return created;
  const [fetched] = await tx.select().from(wallets).where(eq(wallets.userId, userId));
  return fetched;
}

export async function creditWalletAvailableTx(
  tx: DbOrTx,
  params: {
    userId: number;
    amountUsd: string;
    category: 'cashback_credit' | 'referral_reward' | 'admin_adjustment' | 'reward_redemption';
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    description: string;
    countAsLifetime?: boolean;
    adminId?: number;
  }
) {
  if (cmpDec(params.amountUsd, '0') <= 0) {
    throw new LedgerError('Credit amount must be positive');
  }

  const dup = await tx
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, params.idempotencyKey));
  if (dup.length > 0) {
    return { wallet: await ensureWalletTx(tx, params.userId), entry: dup[0], duplicate: true };
  }

  await ensureWalletTx(tx, params.userId);
  const [wallet] = await tx
    .select()
    .from(wallets)
    .where(eq(wallets.userId, params.userId))
    .for('update');

  const before = wallet.availableBalance;
  const after = addDec(before, params.amountUsd);
  const newLifetime = params.countAsLifetime
    ? addDec(wallet.lifetimeCashback, params.amountUsd)
    : wallet.lifetimeCashback;

  const [updatedWallet] = await tx
    .update(wallets)
    .set({
      availableBalance: after,
      lifetimeCashback: newLifetime,
      updatedAt: new Date(),
    })
    .where(eq(wallets.id, wallet.id))
    .returning();

  const [entry] = await tx
    .insert(ledgerEntries)
    .values({
      walletId: wallet.id,
      userId: params.userId,
      ledgerAccountCode: 'USER_AVAILABLE',
      category: params.category,
      direction: 'credit',
      amountUsd: params.amountUsd,
      balanceBefore: before,
      balanceAfter: after,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      idempotencyKey: params.idempotencyKey,
      description: params.description,
      createdByAdminId: params.adminId ?? null,
    })
    .returning();

  return { wallet: updatedWallet, entry, duplicate: false };
}

export async function creditWalletPendingTx(
  tx: DbOrTx,
  params: {
    userId: number;
    amountUsd: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    description: string;
  }
) {
  if (cmpDec(params.amountUsd, '0') <= 0) {
    throw new LedgerError('Pending credit amount must be positive');
  }

  const dup = await tx
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, params.idempotencyKey));
  if (dup.length > 0) {
    return { wallet: await ensureWalletTx(tx, params.userId), entry: dup[0], duplicate: true };
  }

  await ensureWalletTx(tx, params.userId);
  const [wallet] = await tx
    .select()
    .from(wallets)
    .where(eq(wallets.userId, params.userId))
    .for('update');

  const before = wallet.pendingBalance;
  const after = addDec(before, params.amountUsd);

  const [updatedWallet] = await tx
    .update(wallets)
    .set({
      pendingBalance: after,
      updatedAt: new Date(),
    })
    .where(eq(wallets.id, wallet.id))
    .returning();

  const [entry] = await tx
    .insert(ledgerEntries)
    .values({
      walletId: wallet.id,
      userId: params.userId,
      ledgerAccountCode: 'USER_PENDING',
      category: 'cashback_credit',
      direction: 'credit',
      amountUsd: params.amountUsd,
      balanceBefore: before,
      balanceAfter: after,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      idempotencyKey: params.idempotencyKey,
      description: params.description,
    })
    .returning();

  return { wallet: updatedWallet, entry, duplicate: false };
}

export async function promotePendingCashbackTx(
  tx: DbOrTx,
  params: {
    userId: number;
    amountUsd: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    description: string;
  }
) {
  // Move a confirmed cashback amount from pending to available. Both legs
  // are recorded so the wallet history stays auditable, and the amount
  // counts toward lifetime cashback exactly once (at promotion time).
  if (cmpDec(params.amountUsd, '0') <= 0) {
    throw new LedgerError('Promotion amount must be positive');
  }
  const dup = await tx
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, params.idempotencyKey));
  if (dup.length > 0) {
    return { duplicate: true };
  }
  await ensureWalletTx(tx, params.userId);
  const [wallet] = await tx
    .select()
    .from(wallets)
    .where(eq(wallets.userId, params.userId))
    .for('update');
  if (cmpDec(wallet.pendingBalance, params.amountUsd) < 0) {
    throw new LedgerError('Insufficient pending balance to promote cashback', 409);
  }
  const pendingBefore = wallet.pendingBalance;
  const pendingAfter = subDec(pendingBefore, params.amountUsd);
  const availBefore = wallet.availableBalance;
  const availAfter = addDec(availBefore, params.amountUsd);
  const newLifetime = addDec(wallet.lifetimeCashback, params.amountUsd);
  await tx
    .update(wallets)
    .set({
      pendingBalance: pendingAfter,
      availableBalance: availAfter,
      lifetimeCashback: newLifetime,
      updatedAt: new Date(),
    })
    .where(eq(wallets.id, wallet.id));
  await tx.insert(ledgerEntries).values({
    walletId: wallet.id,
    userId: params.userId,
    ledgerAccountCode: 'USER_PENDING',
    category: 'cashback_credit',
    direction: 'debit',
    amountUsd: params.amountUsd,
    balanceBefore: pendingBefore,
    balanceAfter: pendingAfter,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    idempotencyKey: `${params.idempotencyKey}:pending`,
    description: `Cashback confirmed: ${params.description}`,
  });
  await tx.insert(ledgerEntries).values({
    walletId: wallet.id,
    userId: params.userId,
    ledgerAccountCode: 'USER_AVAILABLE',
    category: 'cashback_credit',
    direction: 'credit',
    amountUsd: params.amountUsd,
    balanceBefore: availBefore,
    balanceAfter: availAfter,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    idempotencyKey: `${params.idempotencyKey}:available`,
    description: `Cashback confirmed: ${params.description}`,
  });
  return { duplicate: false };
}

export async function reversePendingCashbackTx(
  tx: DbOrTx,
  params: {
    userId: number;
    amountUsd: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    description: string;
  }
) {
  const dup = await tx
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, params.idempotencyKey));
  if (dup.length > 0) {
    return { duplicate: true };
  }
  await ensureWalletTx(tx, params.userId);
  const [wallet] = await tx
    .select()
    .from(wallets)
    .where(eq(wallets.userId, params.userId))
    .for('update');
  const before = wallet.pendingBalance;
  if (cmpDec(before, params.amountUsd) < 0) {
    throw new LedgerError('Insufficient pending balance to reverse cashback', 409);
  }
  const after = subDec(before, params.amountUsd);
  await tx
    .update(wallets)
    .set({ pendingBalance: after, updatedAt: new Date() })
    .where(eq(wallets.id, wallet.id));
  await tx.insert(ledgerEntries).values({
    walletId: wallet.id,
    userId: params.userId,
    ledgerAccountCode: 'USER_PENDING',
    category: 'cashback_reversal',
    direction: 'debit',
    amountUsd: params.amountUsd,
    balanceBefore: before,
    balanceAfter: after,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    idempotencyKey: params.idempotencyKey,
    description: params.description,
  });
  return { duplicate: false };
}

export async function reverseAvailableCashbackTx(
  tx: DbOrTx,
  params: {
    userId: number;
    amountUsd: string;
    referenceType: string;
    referenceId: string;
    idempotencyKey: string;
    description: string;
    adminId?: number;
  }
) {
  const dup = await tx
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, params.idempotencyKey));
  if (dup.length > 0) {
    return { duplicate: true };
  }

  await ensureWalletTx(tx, params.userId);
  const [wallet] = await tx
    .select()
    .from(wallets)
    .where(eq(wallets.userId, params.userId))
    .for('update');

  // A reversal must never get stuck just because the user already
  // withdrew part of the balance: debit what is available, record the
  // unrecovered shortfall as an auditable ledger entry for admin
  // reconciliation, and still mark the cashback reversed. Future
  // credits do not auto-repay the shortfall; an admin settles it.
  const before = wallet.availableBalance;
  const recovered = cmpDec(before, params.amountUsd) >= 0 ? params.amountUsd : before;
  const shortfall = subDec(params.amountUsd, recovered);
  const after = subDec(before, recovered);
  const newLifetime = cmpDec(wallet.lifetimeCashback, params.amountUsd) >= 0
    ? subDec(wallet.lifetimeCashback, params.amountUsd)
    : '0.000000';

  await tx
    .update(wallets)
    .set({
      availableBalance: after,
      lifetimeCashback: newLifetime,
      updatedAt: new Date(),
    })
    .where(eq(wallets.id, wallet.id));

  await tx.insert(ledgerEntries).values({
    walletId: wallet.id,
    userId: params.userId,
    ledgerAccountCode: 'USER_AVAILABLE',
    category: 'cashback_reversal',
    direction: 'debit',
    amountUsd: recovered,
    balanceBefore: before,
    balanceAfter: after,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    idempotencyKey: params.idempotencyKey,
    description: cmpDec(shortfall, '0') > 0 ? `${params.description} (shortfall $${shortfall} unrecovered: balance already withdrawn)` : params.description,
    createdByAdminId: params.adminId ?? null,
  });
  if (cmpDec(shortfall, '0') > 0) {
    await tx.insert(ledgerEntries).values({
      walletId: wallet.id,
      userId: params.userId,
      ledgerAccountCode: 'USER_AVAILABLE',
      category: 'cashback_reversal',
      direction: 'debit',
      amountUsd: shortfall,
      balanceBefore: after,
      balanceAfter: after,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      idempotencyKey: `${params.idempotencyKey}:shortfall`,
      description: `Unrecovered reversal shortfall for ${params.referenceType} #${params.referenceId}: user had withdrawn $${shortfall} before reversal. Admin reconciliation required.`,
      createdByAdminId: params.adminId ?? null,
    });
  }

  return { duplicate: false, shortfall };
}

export async function submitWithdrawalRequest(params: {
  userId: number;
  paymentMethodId: number;
  userPaymentAccountId?: number;
  accountHolderName: string;
  accountNumber: string;
  bankOrNetwork: string;
  amountUsd: string;
  usdToIdrRate: string;
  highRiskThresholdUsd: string;
  idempotencyKey: string;
}) {
  return db.transaction(async (tx) => {
    // Idempotency guard
    const existing = await tx
      .select()
      .from(withdrawals)
      .where(
        and(
          eq(withdrawals.idempotencyKey, params.idempotencyKey),
          eq(withdrawals.userId, params.userId)
        )
      );
    if (existing.length > 0) {
      return { withdrawal: existing[0], duplicate: true };
    }

    const [method] = await tx
      .select()
      .from(paymentMethods)
      .where(eq(paymentMethods.id, params.paymentMethodId));
    if (!method || !method.isActive) {
      throw new LedgerError('Payment method is unavailable', 400);
    }

    // Manual payout verification: withdrawals go only to a saved
    // account an admin has verified (name/ownership checked). Free-text
    // destinations bypass that check, so they are not accepted.
    if (!params.userPaymentAccountId) {
      throw new LedgerError(
        'Pilih akun payout tersimpan yang sudah terverifikasi admin. Tambahkan akun payout lalu tunggu verifikasi admin sebelum menarik dana.',
        403
      );
    }
    const [payoutAccount] = await tx
      .select()
      .from(userPaymentAccounts)
      .where(
        and(
          eq(userPaymentAccounts.id, params.userPaymentAccountId),
          eq(userPaymentAccounts.userId, params.userId)
        )
      );
    if (!payoutAccount) {
      throw new LedgerError('Akun payout tidak ditemukan', 404);
    }
    if (!payoutAccount.isVerified) {
      throw new LedgerError(
        'Akun payout ini belum terverifikasi admin. Tunggu persetujuan admin sebelum menarik dana ke akun ini.',
        403
      );
    }
    if (payoutAccount.paymentMethodId !== params.paymentMethodId) {
      throw new LedgerError(
        'Metode penarikan harus sama dengan metode akun payout terverifikasi yang dipilih.',
        400
      );
    }
    if (
      payoutAccount.accountNumber !== params.accountNumber ||
      payoutAccount.accountHolderName !== params.accountHolderName
    ) {
      throw new LedgerError(
        'Detail penarikan harus sama persis dengan akun payout terverifikasi yang dipilih.',
        400
      );
    }

    if (cmpDec(params.amountUsd, method.minWithdrawalUsd) < 0) {
      throw new LedgerError(`Minimum withdrawal for ${method.name} is $${method.minWithdrawalUsd}`, 400);
    }
    if (cmpDec(params.amountUsd, method.maxWithdrawalUsd) > 0) {
      throw new LedgerError(`Maximum withdrawal for ${method.name} is $${method.maxWithdrawalUsd}`, 400);
    }

    let feeUsd = '0.000000';
    if (method.feeType === 'fixed') {
      feeUsd = method.feeValue;
    } else if (method.feeType === 'percentage') {
      feeUsd = pctDec(params.amountUsd, method.feeValue);
    }

    const netAmountUsd = subDec(params.amountUsd, feeUsd);
    if (cmpDec(netAmountUsd, '0') <= 0) {
      throw new LedgerError('Net withdrawal amount after fees must be positive', 400);
    }

    await ensureWalletTx(tx, params.userId);
    const [wallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.userId, params.userId))
      .for('update');

    if (cmpDec(wallet.availableBalance, params.amountUsd) < 0) {
      throw new LedgerError('Insufficient available balance', 409);
    }

    const targetCurrency = method.currency;
    const exchangeRate = targetCurrency === 'IDR' ? params.usdToIdrRate : '1.000000';
    const netTargetRaw = targetCurrency === 'IDR' ? mulDec(netAmountUsd, exchangeRate) : netAmountUsd;
    const netTargetAmount = formatDec2(parseDec(netTargetRaw));

    const availBefore = wallet.availableBalance;
    const availAfter = subDec(availBefore, params.amountUsd);
    const reservedAfter = addDec(wallet.reservedBalance, params.amountUsd);

    await tx
      .update(wallets)
      .set({
        availableBalance: availAfter,
        reservedBalance: reservedAfter,
        updatedAt: new Date(),
      })
      .where(eq(wallets.id, wallet.id));

    let verifiedAccountSnapshot = {
      paymentMethodCode: method.code,
      paymentMethodName: method.name,
      accountHolderName: params.accountHolderName,
      accountNumber: params.accountNumber,
      bankOrNetwork: params.bankOrNetwork,
    };

    if (params.userPaymentAccountId) {
      const [savedAcct] = await tx
        .select()
        .from(userPaymentAccounts)
        .where(eq(userPaymentAccounts.id, params.userPaymentAccountId));
      if (!savedAcct || savedAcct.userId !== params.userId) {
        throw new LedgerError('Saved payout account not found', 404);
      }
      verifiedAccountSnapshot = {
        paymentMethodCode: method.code,
        paymentMethodName: method.name,
        accountHolderName: savedAcct.accountHolderName,
        accountNumber: savedAcct.accountNumber,
        bankOrNetwork: savedAcct.bankOrNetwork,
      };
    }

    const riskFlag = cmpDec(params.amountUsd, params.highRiskThresholdUsd) >= 0;

    const [created] = await tx
      .insert(withdrawals)
      .values({
        userId: params.userId,
        walletId: wallet.id,
        paymentMethodId: method.id,
        userPaymentAccountId: params.userPaymentAccountId ?? null,
        amountUsd: params.amountUsd,
        feeUsd,
        netAmountUsd,
        targetCurrency,
        exchangeRate,
        netTargetAmount,
        payoutAccountSnapshot: verifiedAccountSnapshot,
        status: riskFlag ? 'under_review' : 'pending',
        riskFlag,
        idempotencyKey: params.idempotencyKey,
      })
      .returning();

    await tx.insert(withdrawalStatusHistory).values({
      withdrawalId: created.id,
      fromStatus: null,
      toStatus: created.status,
      note: riskFlag ? 'High-value withdrawal flagged for compliance review' : 'Withdrawal submitted by user',
    });

    await tx.insert(ledgerEntries).values({
      walletId: wallet.id,
      userId: params.userId,
      ledgerAccountCode: 'USER_AVAILABLE',
      category: 'withdrawal_reservation',
      direction: 'debit',
      amountUsd: params.amountUsd,
      balanceBefore: availBefore,
      balanceAfter: availAfter,
      referenceType: 'withdrawal',
      referenceId: String(created.id),
      idempotencyKey: `wd_reserve:${created.id}`,
      description: `Funds reserved for withdrawal #${created.id} (${method.name})`,
    });

    return { withdrawal: created, duplicate: false };
  });
}

export async function transitionWithdrawalStatus(params: {
  withdrawalId: number;
  toStatus: 'under_review' | 'approved' | 'processing' | 'completed' | 'rejected' | 'failed' | 'cancelled';
  adminId?: number;
  actorUserId?: number;
  txReference?: string;
  note?: string;
}) {
  return db.transaction(async (tx) => {
    const [wd] = await tx
      .select()
      .from(withdrawals)
      .where(eq(withdrawals.id, params.withdrawalId))
      .for('update');
    if (!wd) throw new LedgerError('Withdrawal not found', 404);

    if (params.actorUserId && wd.userId !== params.actorUserId) {
      throw new LedgerError('Forbidden', 403);
    }
    if (params.actorUserId && params.toStatus !== 'cancelled') {
      throw new LedgerError('Users may only cancel pending withdrawals', 403);
    }

    const terminalStates = new Set(['completed', 'rejected', 'failed', 'cancelled']);
    if (terminalStates.has(wd.status)) {
      throw new LedgerError(`Withdrawal is already in terminal state: ${wd.status}`, 409);
    }

    if (params.toStatus === 'cancelled' && !['pending', 'under_review'].includes(wd.status)) {
      throw new LedgerError('Only pending or under-review withdrawals can be cancelled', 409);
    }

    if (params.toStatus === 'completed' && !params.txReference?.trim()) {
      throw new LedgerError('Verified payment transaction reference is required to mark withdrawal completed', 400);
    }

    const [wallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.id, wd.walletId))
      .for('update');

    const releaseStates = new Set(['rejected', 'failed', 'cancelled']);
    if (releaseStates.has(params.toStatus)) {
      // Release reserved funds back to available exactly once
      const availBefore = wallet.availableBalance;
      const availAfter = addDec(availBefore, wd.amountUsd);
      const reservedAfter = subDec(wallet.reservedBalance, wd.amountUsd);
      if (cmpDec(reservedAfter, '0') < 0) {
        throw new LedgerError('Wallet reserved balance integrity violation', 500);
      }

      await tx
        .update(wallets)
        .set({
          availableBalance: availAfter,
          reservedBalance: reservedAfter,
          updatedAt: new Date(),
        })
        .where(eq(wallets.id, wallet.id));

      await tx.insert(ledgerEntries).values({
        walletId: wallet.id,
        userId: wd.userId,
        ledgerAccountCode: 'USER_AVAILABLE',
        category: 'withdrawal_reversal',
        direction: 'credit',
        amountUsd: wd.amountUsd,
        balanceBefore: availBefore,
        balanceAfter: availAfter,
        referenceType: 'withdrawal',
        referenceId: String(wd.id),
        idempotencyKey: `wd_release:${wd.id}`,
        description: `Released reserved funds for ${params.toStatus} withdrawal #${wd.id}`,
        createdByAdminId: params.adminId ?? null,
      });
    } else if (params.toStatus === 'completed') {
      const reservedBefore = wallet.reservedBalance;
      const reservedAfter = subDec(reservedBefore, wd.amountUsd);
      if (cmpDec(reservedAfter, '0') < 0) {
        throw new LedgerError('Wallet reserved balance integrity violation', 500);
      }
      const totalWithdrawnAfter = addDec(wallet.totalWithdrawn, wd.amountUsd);

      await tx
        .update(wallets)
        .set({
          reservedBalance: reservedAfter,
          totalWithdrawn: totalWithdrawnAfter,
          updatedAt: new Date(),
        })
        .where(eq(wallets.id, wallet.id));

      await tx.insert(ledgerEntries).values({
        walletId: wallet.id,
        userId: wd.userId,
        ledgerAccountCode: 'USER_RESERVED',
        category: 'withdrawal_completion',
        direction: 'debit',
        amountUsd: wd.amountUsd,
        balanceBefore: reservedBefore,
        balanceAfter: reservedAfter,
        referenceType: 'withdrawal',
        referenceId: String(wd.id),
        idempotencyKey: `wd_complete:${wd.id}`,
        description: `Completed payout #${wd.id} (Ref: ${params.txReference})`,
        createdByAdminId: params.adminId ?? null,
      });
    }

    const [updated] = await tx
      .update(withdrawals)
      .set({
        status: params.toStatus,
        txReference: params.txReference ?? wd.txReference,
        reviewedByAdminId: params.adminId ?? wd.reviewedByAdminId,
        reviewNote: params.note ?? wd.reviewNote,
        updatedAt: new Date(),
      })
      .where(eq(withdrawals.id, wd.id))
      .returning();

    await tx.insert(withdrawalStatusHistory).values({
      withdrawalId: wd.id,
      fromStatus: wd.status,
      toStatus: params.toStatus,
      changedByAdminId: params.adminId ?? null,
      note: params.note ?? null,
    });

    if (params.adminId) {
      await tx.insert(auditLogs).values({
        actorType: 'admin',
        actorId: String(params.adminId),
        action: `withdrawal_${params.toStatus}`,
        resourceType: 'withdrawal',
        resourceId: String(wd.id),
        detailsJson: {
          previousStatus: wd.status,
          toStatus: params.toStatus,
          amountUsd: wd.amountUsd,
          txReference: params.txReference ?? null,
          note: params.note ?? null,
        },
      });
    }

    return updated;
  });
}

export async function adminAdjustWalletBalanceTx(
  tx: DbOrTx,
  params: {
    userId: number;
    amountUsd: string; // positive
    direction: 'credit' | 'debit';
    reason: string;
    adminId: number;
    idempotencyKey: string;
  }
) {
  if (cmpDec(params.amountUsd, '0') <= 0) {
    throw new LedgerError('Adjustment amount must be positive');
  }
  const dup = await tx
    .select()
    .from(ledgerEntries)
    .where(eq(ledgerEntries.idempotencyKey, params.idempotencyKey));
  if (dup.length > 0) {
    return { duplicate: true, entry: dup[0] };
  }

  await ensureWalletTx(tx, params.userId);
  const [wallet] = await tx
    .select()
    .from(wallets)
    .where(eq(wallets.userId, params.userId))
    .for('update');

  const before = wallet.availableBalance;
  const after =
    params.direction === 'credit'
      ? addDec(before, params.amountUsd)
      : subDec(before, params.amountUsd);

  if (cmpDec(after, '0') < 0) {
    throw new LedgerError('Adjustment would result in negative wallet balance', 409);
  }

  await tx
    .update(wallets)
    .set({ availableBalance: after, updatedAt: new Date() })
    .where(eq(wallets.id, wallet.id));

  const [entry] = await tx
    .insert(ledgerEntries)
    .values({
      walletId: wallet.id,
      userId: params.userId,
      ledgerAccountCode: 'USER_AVAILABLE',
      category: 'admin_adjustment',
      direction: params.direction,
      amountUsd: params.amountUsd,
      balanceBefore: before,
      balanceAfter: after,
      referenceType: 'admin_adjustment',
      referenceId: String(params.adminId),
      idempotencyKey: params.idempotencyKey,
      description: params.reason,
      createdByAdminId: params.adminId,
    })
    .returning();

  await tx.insert(auditLogs).values({
    actorType: 'admin',
    actorId: String(params.adminId),
    action: 'wallet_admin_adjustment',
    resourceType: 'wallet',
    resourceId: String(wallet.id),
    detailsJson: {
      userId: params.userId,
      direction: params.direction,
      amountUsd: params.amountUsd,
      reason: params.reason,
    },
  });

  return { duplicate: false, entry };
}

export async function adminAdjustWalletBalance(params: {
  userId: number;
  amountUsd: string; // positive
  direction: 'credit' | 'debit';
  reason: string;
  adminId: number;
  idempotencyKey: string;
}) {
  return db.transaction(async (tx) => adminAdjustWalletBalanceTx(tx, params));
}
