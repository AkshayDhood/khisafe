import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { archiveAccount, createAccount } from '../src/core/database/repositories/accounts';
import { createCategory } from '../src/core/database/repositories/categories';
import {
  confirmPendingSmsTransaction,
  confirmSmsTransferCandidate,
  findAndCreateTransferCandidateForPendingSms,
  listPendingSmsTransactions,
  listPendingSmsTransferCandidates,
  rejectSmsTransferCandidate,
} from '../src/core/database/repositories/smsReview';
import { createTransaction, listTransactions } from '../src/core/database/repositories/transactions';
import { incomeExpenseTotals, computeAccountBalance } from '../src/features/home/services/accounting';
import {
  TRANSFER_WINDOW_MS,
  evaluateTransferCandidateMatch,
  hashSmsReference,
  normalizeSmsReference,
  type SmsTransferCandidateLeg,
} from '../src/features/sms-import/services/smsTransferMatching';
import type { AccountType } from '../src/shared/types/domain';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { createHash } = require('node:crypto') as {
  createHash: (algorithm: string) => {
    update: (data: string, encoding: string) => { digest: (encoding: string) => string };
  };
};

async function insertPendingSms(
  db: DbClient,
  input: {
    id: string;
    fingerprint: string;
    type: 'expense' | 'income';
    amountPaise: number;
    accountId: string | null;
    paymentMethod?: 'bank_transfer' | 'upi' | 'debit_card' | 'credit_card' | 'cash' | 'other';
    merchant?: string | null;
    receivedAtMs: number;
    referenceHash?: string | null;
    maskedReferenceId?: string | null;
    institutionCode?: string | null;
  },
): Promise<void> {
  await db.run(
    `INSERT INTO pending_sms_transactions (
       id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
       local_date, local_time, merchant, payment_method, confidence, category_id,
       account_id, status, received_at_ms, reference_hash, institution_code, created_at, updated_at
     ) VALUES (?, ?, ?, 'XXXX1234', ?, ?, '2026-11-20', '10:00:00', ?, ?, 90, NULL, ?, 'pending', ?, ?, ?, '2026-11-20T10:00:00Z', '2026-11-20T10:00:00Z')`,
    [
      input.id,
      input.fingerprint,
      input.maskedReferenceId ?? null,
      input.type,
      input.amountPaise,
      input.merchant ?? null,
      input.paymentMethod ?? 'bank_transfer',
      input.accountId,
      input.receivedAtMs,
      input.referenceHash ?? null,
      input.institutionCode ?? null,
    ],
  );
}

describe('Phase 6: SMS Bank Transfer Matching', () => {
  const accountTypes = new Map<string, AccountType>([
    ['acc-hdfc', 'bank'],
    ['acc-sbi', 'bank'],
    ['acc-savings', 'savings'],
    ['acc-cash', 'cash'],
    ['acc-card', 'credit_card'],
  ]);
  const t0 = 1_700_000_000_000;

  it('1-6. matches debit & credit within 30-min inclusive window, handles missing/conflicting UTR, and reverse arrival order', () => {
    const utrHash = hashSmsReference('UTR-123456789');
    const debit: SmsTransferCandidateLeg = {
      id: 'd1',
      type: 'expense',
      amountPaise: 1_000_000,
      accountId: 'acc-hdfc',
      paymentMethod: 'bank_transfer',
      merchant: null,
      receivedAtMs: t0,
      referenceHash: utrHash,
    };
    const creditAt30Min: SmsTransferCandidateLeg = {
      id: 'c1',
      type: 'income',
      amountPaise: 1_000_000,
      accountId: 'acc-sbi',
      paymentMethod: 'bank_transfer',
      merchant: null,
      receivedAtMs: t0 + TRANSFER_WINDOW_MS,
      referenceHash: hashSmsReference('utr123456789'),
    };

    // 1 & 4. Inclusive 30-minute boundary + matching UTR
    const matched = evaluateTransferCandidateMatch(
      creditAt30Min,
      [debit],
      accountTypes,
      new Set(),
    );
    expect(matched).toEqual({
      kind: 'unique',
      debitPendingSmsId: 'd1',
      creditPendingSmsId: 'c1',
      sourceAccountId: 'acc-hdfc',
      destinationAccountId: 'acc-sbi',
      amountPaise: 1_000_000,
      utrStatus: 'matched',
    });

    // 6. Reverse arrival order (credit arrives first, debit arrives later)
    const reverse = evaluateTransferCandidateMatch(
      debit,
      [creditAt30Min],
      accountTypes,
      new Set(),
    );
    expect(reverse).toEqual(matched);

    // 5. > 30 minutes apart never matches even with identical UTR
    const pastWindow = evaluateTransferCandidateMatch(
      { ...creditAt30Min, receivedAtMs: t0 + TRANSFER_WINDOW_MS + 1 },
      [debit],
      accountTypes,
      new Set(),
    );
    expect(pastWindow).toEqual({ kind: 'none' });

    // 2. Missing UTR produces unverified suggestion when bank-movement criteria match
    const unverified = evaluateTransferCandidateMatch(
      { ...creditAt30Min, referenceHash: null },
      [{ ...debit, referenceHash: null }],
      accountTypes,
      new Set(),
    );
    expect(unverified).toMatchObject({ kind: 'unique', utrStatus: 'unverified' });

    // 3. Different UTR hashes prevent matching
    const mismatchUtr = evaluateTransferCandidateMatch(
      { ...creditAt30Min, referenceHash: hashSmsReference('UTR999999999') },
      [debit],
      accountTypes,
      new Set(),
    );
    expect(mismatchUtr).toEqual({ kind: 'none' });
  });

  it('7-12. prevents matching on amount mismatch, same/unresolved/inactive accounts, ambiguity, and merchant purchases', () => {
    const utrHash = hashSmsReference('UTR111222333');
    const debit: SmsTransferCandidateLeg = {
      id: 'd1',
      type: 'expense',
      amountPaise: 50_000,
      accountId: 'acc-hdfc',
      paymentMethod: 'bank_transfer',
      merchant: null,
      receivedAtMs: t0,
      referenceHash: utrHash,
    };

    // 7. Amount mismatch
    expect(
      evaluateTransferCandidateMatch(
        {
          id: 'c1',
          type: 'income',
          amountPaise: 50_001,
          accountId: 'acc-sbi',
          paymentMethod: 'bank_transfer',
          merchant: null,
          receivedAtMs: t0 + 1000,
          referenceHash: utrHash,
        },
        [debit],
        accountTypes,
        new Set(),
      ),
    ).toEqual({ kind: 'none' });

    // 8. Same account on both sides
    expect(
      evaluateTransferCandidateMatch(
        {
          id: 'c1',
          type: 'income',
          amountPaise: 50_000,
          accountId: 'acc-hdfc',
          paymentMethod: 'bank_transfer',
          merchant: null,
          receivedAtMs: t0 + 1000,
          referenceHash: utrHash,
        },
        [debit],
        accountTypes,
        new Set(),
      ),
    ).toEqual({ kind: 'none' });

    // 9. Unresolved account
    expect(
      evaluateTransferCandidateMatch(
        {
          id: 'c1',
          type: 'income',
          amountPaise: 50_000,
          accountId: null,
          paymentMethod: 'bank_transfer',
          merchant: null,
          receivedAtMs: t0 + 1000,
          referenceHash: utrHash,
        },
        [debit],
        accountTypes,
        new Set(),
      ),
    ).toEqual({ kind: 'none' });

    // 10. Inactive (archived) account absent from activeAccountTypes
    expect(
      evaluateTransferCandidateMatch(
        {
          id: 'c1',
          type: 'income',
          amountPaise: 50_000,
          accountId: 'acc-archived',
          paymentMethod: 'bank_transfer',
          merchant: null,
          receivedAtMs: t0 + 1000,
          referenceHash: utrHash,
        },
        [debit],
        accountTypes,
        new Set(),
      ),
    ).toEqual({ kind: 'none' });

    // 11. Multiple candidates -> ambiguous (does not arbitrarily pair)
    expect(
      evaluateTransferCandidateMatch(
        {
          id: 'c1',
          type: 'income',
          amountPaise: 50_000,
          accountId: 'acc-sbi',
          paymentMethod: 'bank_transfer',
          merchant: null,
          receivedAtMs: t0 + 1000,
          referenceHash: null,
        },
        [
          { ...debit, id: 'd1', referenceHash: null },
          { ...debit, id: 'd2', accountId: 'acc-savings', referenceHash: null },
        ],
        accountTypes,
        new Set(),
      ),
    ).toEqual({ kind: 'ambiguous' });

    // 12. Ordinary merchant purchase without matching UTR does not match unrelated income
    expect(
      evaluateTransferCandidateMatch(
        {
          id: 'c1',
          type: 'income',
          amountPaise: 50_000,
          accountId: 'acc-sbi',
          paymentMethod: 'bank_transfer',
          merchant: null,
          receivedAtMs: t0 + 1000,
          referenceHash: null,
        },
        [{ ...debit, merchant: 'Amazon', referenceHash: null }],
        accountTypes,
        new Set(),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('13-15. normalizes and hashes UTR with SHA-256 matching Node crypto without storing plaintext', () => {
    const raw = '  utr-9876543210  ';
    const normalized = normalizeSmsReference(raw);
    expect(normalized).toBe('UTR9876543210');

    const expectedSha256 = createHash('sha256').update(normalized!, 'utf8').digest('hex');
    const hashed = hashSmsReference(raw);
    expect(hashed).toBe(expectedSha256);
    expect(hashed).not.toContain('9876543210');
    expect(hashSmsReference('   ')).toBeNull();
    expect(hashSmsReference('12')).toBeNull();

    // Fixed cross-language test vectors (must match Kotlin BankSmsParser.hashNormalizedReference)
    expect(hashSmsReference('  utr-123456789  ')).toBe(
      '84d1b48df34b79e4fc37799e380bde5880438e485b66ed1d7a803f1802833023',
    );
    expect(hashSmsReference('NEFT/9988-7766')).toBe(
      '6cfb41bb891508f9c0b2ecd06817bac68861ccc04133f08b9e1df6122dcda82f',
    );
  });

  it('16-23. confirms transfer atomically/idempotently, preserves totals, handles rejection, and blocks concurrency duplicates', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC Bank',
      type: 'bank',
      openingBalancePaise: 200_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
    });
    const sbi = await createAccount(db, {
      name: 'SBI Bank',
      type: 'bank',
      openingBalancePaise: 50_000,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
    });
    const food = await createCategory(db, {
      name: 'Food',
      kind: 'expense',
      icon: 'food',
      color: '#000',
    });

    const utrHash = hashSmsReference('NEFT99887766')!;
    await insertPendingSms(db, {
      id: 'sms-debit-1',
      fingerprint: 'fp-d-1',
      type: 'expense',
      amountPaise: 100_000,
      accountId: hdfc.id,
      receivedAtMs: t0,
      referenceHash: utrHash,
      maskedReferenceId: 'XXXX7766',
      institutionCode: 'HDFC',
    });
    await insertPendingSms(db, {
      id: 'sms-credit-1',
      fingerprint: 'fp-c-1',
      type: 'income',
      amountPaise: 100_000,
      accountId: sbi.id,
      receivedAtMs: t0 + 120_000,
      referenceHash: utrHash,
      maskedReferenceId: 'XXXX7766',
      institutionCode: 'SBI',
    });

    // Concurrent candidate creation produces at most one candidate
    await Promise.all([
      findAndCreateTransferCandidateForPendingSms(db, 'sms-debit-1'),
      findAndCreateTransferCandidateForPendingSms(db, 'sms-credit-1'),
    ]);
    const candidates = await listPendingSmsTransferCandidates(db);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.utrStatus).toBe('matched');

    // Before confirmation, totals and balances are unaffected
    expect(incomeExpenseTotals(await listTransactions(db))).toEqual({
      incomePaise: 0,
      expensePaise: 0,
      netPaise: 0,
    });

    // Concurrent / repeated confirmation creates exactly one transfer transaction
    const [tx1, tx2] = await Promise.all([
      confirmSmsTransferCandidate(db, candidates[0]!.id),
      confirmSmsTransferCandidate(db, candidates[0]!.id),
    ]);
    expect(tx1.id).toBe(tx2.id);
    expect(tx1.type).toBe('transfer');
    expect(tx1.accountId).toBe(hdfc.id);
    expect(tx1.counterpartyAccountId).toBe(sbi.id);
    expect(tx1.amountPaise).toBe(100_000);

    const allTxs = await listTransactions(db);
    expect(allTxs).toHaveLength(1);
    expect(incomeExpenseTotals(allTxs)).toEqual({
      incomePaise: 0,
      expensePaise: 0,
      netPaise: 0,
    });
    expect(computeAccountBalance(hdfc, allTxs, [])).toBe(100_000);
    expect(computeAccountBalance(sbi, allTxs, [])).toBe(150_000);
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
    expect(await listPendingSmsTransferCandidates(db)).toHaveLength(0);

    // Rejection preserves both original SMSs as separate pending transactions
    await insertPendingSms(db, {
      id: 'sms-debit-2',
      fingerprint: 'fp-d-2',
      type: 'expense',
      amountPaise: 25_000,
      accountId: hdfc.id,
      receivedAtMs: t0 + 10_000,
      referenceHash: null,
    });
    await insertPendingSms(db, {
      id: 'sms-credit-2',
      fingerprint: 'fp-c-2',
      type: 'income',
      amountPaise: 25_000,
      accountId: sbi.id,
      receivedAtMs: t0 + 20_000,
      referenceHash: null,
    });
    const candidate2 = await findAndCreateTransferCandidateForPendingSms(db, 'sms-credit-2');
    expect(candidate2?.utrStatus).toBe('unverified');

    await rejectSmsTransferCandidate(db, candidate2!.id);
    expect(await listPendingSmsTransferCandidates(db)).toHaveLength(0);
    expect(await listPendingSmsTransactions(db)).toHaveLength(2);

    // Re-running matching does not re-suggest the rejected pair
    expect(await findAndCreateTransferCandidateForPendingSms(db, 'sms-debit-2')).toBeNull();

    // Separate confirmation of debit SMS works normally
    await confirmPendingSmsTransaction(db, 'sms-debit-2', {
      type: 'expense',
      amountPaise: 25_000,
      localDate: '2026-11-20',
      localTime: '10:00:00',
      merchant: null,
      paymentMethod: 'bank_transfer',
      categoryId: food.id,
      accountId: hdfc.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    // Manual transfer continues working
    const manualTransfer = await createTransaction(db, {
      type: 'transfer',
      amountPaise: 5_000,
      accountId: sbi.id,
      counterpartyAccountId: hdfc.id,
      localDate: '2026-11-21',
    });
    expect(manualTransfer.type).toBe('transfer');

    // Archived account check
    await archiveAccount(db, sbi.id, true);
    expect(await findAndCreateTransferCandidateForPendingSms(db, 'sms-credit-2')).toBeNull();
  });

  it('24. enforces single active/confirmed pair per debit and credit SMS via partial unique indexes', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'HDFC',
    });
    const sbi = await createAccount(db, {
      name: 'SBI',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'SBI',
    });

    await insertPendingSms(db, {
      id: 'd-1',
      fingerprint: 'fp-d1',
      type: 'expense',
      amountPaise: 10_000,
      accountId: hdfc.id,
      receivedAtMs: t0,
    });
    await insertPendingSms(db, {
      id: 'c-1',
      fingerprint: 'fp-c1',
      type: 'income',
      amountPaise: 10_000,
      accountId: sbi.id,
      receivedAtMs: t0 + 1000,
    });
    await insertPendingSms(db, {
      id: 'c-2',
      fingerprint: 'fp-c2',
      type: 'income',
      amountPaise: 10_000,
      accountId: sbi.id,
      receivedAtMs: t0 + 2000,
    });
    await insertPendingSms(db, {
      id: 'd-2',
      fingerprint: 'fp-d2',
      type: 'expense',
      amountPaise: 10_000,
      accountId: hdfc.id,
      receivedAtMs: t0 + 3000,
    });

    // Active candidate between d-1 and c-1
    await db.run(
      `INSERT INTO sms_transfer_candidates (
         id, debit_pending_sms_id, credit_pending_sms_id,
         source_account_id, destination_account_id,
         amount_paise, utr_status, status, created_at, updated_at
       ) VALUES ('cand-1', 'd-1', 'c-1', ?, ?, 10000, 'unverified', 'pending', '2026-11-20', '2026-11-20')`,
      [hdfc.id, sbi.id],
    );

    // 1. One debit cannot be paired with two active credit candidates
    await expect(
      db.run(
        `INSERT INTO sms_transfer_candidates (
           id, debit_pending_sms_id, credit_pending_sms_id,
           source_account_id, destination_account_id,
           amount_paise, utr_status, status, created_at, updated_at
         ) VALUES ('cand-dup-debit', 'd-1', 'c-2', ?, ?, 10000, 'unverified', 'pending', '2026-11-20', '2026-11-20')`,
        [hdfc.id, sbi.id],
      ),
    ).rejects.toThrow(/UNIQUE/i);

    // 2. One credit cannot be paired with two active debit candidates
    await expect(
      db.run(
        `INSERT INTO sms_transfer_candidates (
           id, debit_pending_sms_id, credit_pending_sms_id,
           source_account_id, destination_account_id,
           amount_paise, utr_status, status, created_at, updated_at
         ) VALUES ('cand-dup-credit', 'd-2', 'c-1', ?, ?, 10000, 'unverified', 'pending', '2026-11-20', '2026-11-20')`,
        [hdfc.id, sbi.id],
      ),
    ).rejects.toThrow(/UNIQUE/i);

    // 3-4. Confirming cand-1 keeps d-1 and c-1 locked even after confirmation; rejected candidate allows d-2/c-2
    await confirmSmsTransferCandidate(db, 'cand-1');
    await expect(
      db.run(
        `INSERT INTO sms_transfer_candidates (
           id, debit_pending_sms_id, credit_pending_sms_id,
           source_account_id, destination_account_id,
           amount_paise, utr_status, status, created_at, updated_at
         ) VALUES ('cand-reuse-confirmed', 'd-1', 'c-2', ?, ?, 10000, 'unverified', 'pending', '2026-11-20', '2026-11-20')`,
        [hdfc.id, sbi.id],
      ),
    ).rejects.toThrow(/UNIQUE/i);

    // Rejected pair (d-2, c-2) does not block d-2 from pairing with a new credit c-3
    await db.run(
      `INSERT INTO sms_transfer_candidates (
         id, debit_pending_sms_id, credit_pending_sms_id,
         source_account_id, destination_account_id,
         amount_paise, utr_status, status, created_at, updated_at
       ) VALUES ('cand-rej', 'd-2', 'c-2', ?, ?, 10000, 'unverified', 'rejected', '2026-11-20', '2026-11-20')`,
      [hdfc.id, sbi.id],
    );
    await insertPendingSms(db, {
      id: 'c-3',
      fingerprint: 'fp-c3',
      type: 'income',
      amountPaise: 10_000,
      accountId: sbi.id,
      receivedAtMs: t0 + 4000,
    });
    const rePaired = await findAndCreateTransferCandidateForPendingSms(db, 'c-3');
    expect(rePaired?.debitPendingSmsId).toBe('d-2');
    expect(rePaired?.creditPendingSmsId).toBe('c-3');
  });

  it('25. rolls back entire confirmation atomically on failure at any stage and keeps repeated confirmation idempotent', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'HDFC',
    });
    const sbi = await createAccount(db, {
      name: 'SBI',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'SBI',
    });

    await insertPendingSms(db, {
      id: 'd-fail',
      fingerprint: 'fp-dfail',
      type: 'expense',
      amountPaise: 40_000,
      accountId: hdfc.id,
      receivedAtMs: t0,
    });
    await insertPendingSms(db, {
      id: 'c-fail',
      fingerprint: 'fp-cfail',
      type: 'income',
      amountPaise: 40_000,
      accountId: sbi.id,
      receivedAtMs: t0 + 1000,
    });
    const cand = await findAndCreateTransferCandidateForPendingSms(db, 'c-fail');
    expect(cand).not.toBeNull();

    const wrapWithFailure = (shouldFail: (sql: string, callIndex: number) => boolean): DbClient => {
      let pendingUpdateCalls = 0;
      const wrapClient = (client: DbClient): DbClient => ({
        exec: (sql, ctx) => client.exec(sql, ctx),
        get: (sql, params) => client.get(sql, params),
        all: (sql, params) => client.all(sql, params),
        run: async (sql, params) => {
          if (sql.includes('UPDATE pending_sms_transactions')) {
            pendingUpdateCalls += 1;
          }
          if (shouldFail(sql, pendingUpdateCalls)) {
            throw new Error('Injected SQL failure');
          }
          return client.run(sql, params);
        },
        withTransaction: (fn) => client.withTransaction((txDb) => fn(wrapClient(txDb))),
        withExclusiveTransaction: (fn) =>
          client.withExclusiveTransaction((txDb) => fn(wrapClient(txDb))),
      });
      return wrapClient(db);
    };

    const assertCleanPendingState = async () => {
      expect(await listTransactions(db)).toHaveLength(0);
      expect(await listPendingSmsTransferCandidates(db)).toHaveLength(1);
      expect(await listPendingSmsTransactions(db)).toHaveLength(2);
    };

    // 1. Failure on transfer insertion
    await expect(
      confirmSmsTransferCandidate(
        wrapWithFailure((sql) => sql.includes('INSERT INTO transactions')),
        cand!.id,
      ),
    ).rejects.toThrow('Injected SQL failure');
    await assertCleanPendingState();

    // 2. Failure on candidate update
    await expect(
      confirmSmsTransferCandidate(
        wrapWithFailure((sql) => sql.includes('UPDATE sms_transfer_candidates')),
        cand!.id,
      ),
    ).rejects.toThrow('Injected SQL failure');
    await assertCleanPendingState();

    // 3. Failure on first pending_sms_transactions update
    await expect(
      confirmSmsTransferCandidate(
        wrapWithFailure((sql, n) => sql.includes('UPDATE pending_sms_transactions') && n === 1),
        cand!.id,
      ),
    ).rejects.toThrow('Injected SQL failure');
    await assertCleanPendingState();

    // 4. Failure on second pending_sms_transactions update
    await expect(
      confirmSmsTransferCandidate(
        wrapWithFailure((sql, n) => sql.includes('UPDATE pending_sms_transactions') && n === 2),
        cand!.id,
      ),
    ).rejects.toThrow('Injected SQL failure');
    await assertCleanPendingState();

    // 5. Successful confirmation followed by repeated confirmation
    const created = await confirmSmsTransferCandidate(db, cand!.id);
    const repeated = await confirmSmsTransferCandidate(db, cand!.id);
    expect(repeated.id).toBe(created.id);
    expect(await listTransactions(db)).toHaveLength(1);

    const smsRows = await db.all<{ id: string; status: string; transaction_id: string }>(
      "SELECT id, status, transaction_id FROM pending_sms_transactions WHERE id IN ('d-fail', 'c-fail')",
    );
    expect(smsRows).toHaveLength(2);
    for (const row of smsRows) {
      expect(row.status).toBe('confirmed');
      expect(row.transaction_id).toBe(created.id);
    }
  });
});
