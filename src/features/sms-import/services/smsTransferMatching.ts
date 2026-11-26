import type { Account, PaymentMethod, TransactionType } from '../../../shared/types/domain';

export const TRANSFER_WINDOW_MS = 30 * 60 * 1000;

export type SmsTransferUtrStatus = 'matched' | 'unverified';
export type SmsTransferCandidateStatus = 'pending' | 'confirmed' | 'rejected' | 'ambiguous';

export type SmsTransferCandidate = {
  id: string;
  debitPendingSmsId: string;
  creditPendingSmsId: string;
  sourceAccountId: string;
  destinationAccountId: string;
  amountPaise: number;
  utrStatus: SmsTransferUtrStatus;
  status: SmsTransferCandidateStatus;
  transferTransactionId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SmsTransferCandidateLeg = {
  id: string;
  type: TransactionType;
  amountPaise: number;
  accountId: string | null;
  paymentMethod: PaymentMethod | null;
  merchant: string | null;
  receivedAtMs: number | null;
  referenceHash: string | null;
};

export type TransferMatchEvaluation =
  | {
      kind: 'unique';
      debitPendingSmsId: string;
      creditPendingSmsId: string;
      sourceAccountId: string;
      destinationAccountId: string;
      amountPaise: number;
      utrStatus: SmsTransferUtrStatus;
    }
  | { kind: 'ambiguous' }
  | { kind: 'none' };

export function normalizeSmsReference(rawReference: string | null | undefined): string | null {
  const normalized =
    rawReference
      ?.trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') ?? '';
  return normalized.length >= 4 ? normalized : null;
}

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256Hex(asciiOrUtf8: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < asciiOrUtf8.length; i += 1) {
    const code = asciiOrUtf8.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }

  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  bytes.push(
    (highBits >>> 24) & 0xff,
    (highBits >>> 16) & 0xff,
    (highBits >>> 8) & 0xff,
    highBits & 0xff,
    (lowBits >>> 24) & 0xff,
    (lowBits >>> 16) & 0xff,
    (lowBits >>> 8) & 0xff,
    lowBits & 0xff,
  );

  const hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const w = new Array<number>(64).fill(0);

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const idx = offset + i * 4;
      w[i] =
        ((bytes[idx]! << 24) |
          (bytes[idx + 1]! << 16) |
          (bytes[idx + 2]! << 8) |
          bytes[idx + 3]!) >>>
        0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e!, 6) ^ rotr(e!, 11) ^ rotr(e!, 25);
      const ch = (e! & f!) ^ (~e! & g!);
      const temp1 = (h! + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a!, 2) ^ rotr(a!, 13) ^ rotr(a!, 22);
      const maj = (a! & b!) ^ (a! & c!) ^ (b! & c!);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d! + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0]! + a!) >>> 0;
    hash[1] = (hash[1]! + b!) >>> 0;
    hash[2] = (hash[2]! + c!) >>> 0;
    hash[3] = (hash[3]! + d!) >>> 0;
    hash[4] = (hash[4]! + e!) >>> 0;
    hash[5] = (hash[5]! + f!) >>> 0;
    hash[6] = (hash[6]! + g!) >>> 0;
    hash[7] = (hash[7]! + h!) >>> 0;
  }

  return hash.map((word) => word.toString(16).padStart(8, '0')).join('');
}

export function hashSmsReference(rawReference: string | null | undefined): string | null {
  const normalized = normalizeSmsReference(rawReference);
  if (!normalized) return null;
  return sha256Hex(normalized);
}

export function isBankMovementLeg(
  type: TransactionType,
  accountType: Account['type'] | undefined,
  paymentMethod: PaymentMethod | null,
  merchant: string | null,
  hasMatchingUtr: boolean,
): boolean {
  if (type !== 'expense' && type !== 'income') return false;
  if (accountType !== 'bank' && accountType !== 'savings') return false;
  if (paymentMethod === 'credit_card') return false;
  if (!hasMatchingUtr && merchant?.trim()) return false;
  return true;
}

export function evaluateTransferCandidateMatch(
  incoming: SmsTransferCandidateLeg,
  existingPending: readonly SmsTransferCandidateLeg[],
  activeAccountTypesById: ReadonlyMap<string, Account['type']>,
  alreadyPairedSmsIds: ReadonlySet<string>,
  rejectedPairKeys?: ReadonlySet<string>,
): TransferMatchEvaluation {
  if (alreadyPairedSmsIds.has(incoming.id)) return { kind: 'none' };
  const incomingAccountId = incoming.accountId;
  if (!incomingAccountId) return { kind: 'none' };
  const incomingAccountType = activeAccountTypesById.get(incomingAccountId);
  if (!incomingAccountType) return { kind: 'none' };
  if (incoming.receivedAtMs === null || incoming.amountPaise <= 0) return { kind: 'none' };
  if (incoming.type !== 'expense' && incoming.type !== 'income') return { kind: 'none' };
  if (incomingAccountType !== 'bank' && incomingAccountType !== 'savings') return { kind: 'none' };
  if (incoming.paymentMethod === 'credit_card') return { kind: 'none' };

  const matches: Extract<TransferMatchEvaluation, { kind: 'unique' }>[] = [];
  for (const candidate of existingPending) {
    if (candidate.id === incoming.id || alreadyPairedSmsIds.has(candidate.id)) continue;
    if (candidate.type === incoming.type) continue;
    if (candidate.amountPaise !== incoming.amountPaise) continue;
    if (!candidate.accountId || candidate.accountId === incomingAccountId) continue;
    const candidateAccountType = activeAccountTypesById.get(candidate.accountId);
    if (!candidateAccountType) continue;
    if (candidate.receivedAtMs === null) continue;
    if (Math.abs(incoming.receivedAtMs - candidate.receivedAtMs) > TRANSFER_WINDOW_MS) continue;

    const debit = incoming.type === 'expense' ? incoming : candidate;
    const credit = incoming.type === 'income' ? incoming : candidate;
    if (rejectedPairKeys?.has(`${debit.id}|${credit.id}`)) continue;

    const bothHaveHash = Boolean(incoming.referenceHash && candidate.referenceHash);
    if (bothHaveHash && incoming.referenceHash !== candidate.referenceHash) continue;

    const hasMatchingUtr = bothHaveHash && incoming.referenceHash === candidate.referenceHash;
    if (
      !isBankMovementLeg(
        incoming.type,
        incomingAccountType,
        incoming.paymentMethod,
        incoming.merchant,
        hasMatchingUtr,
      )
    ) {
      continue;
    }
    if (
      !isBankMovementLeg(
        candidate.type,
        candidateAccountType,
        candidate.paymentMethod,
        candidate.merchant,
        hasMatchingUtr,
      )
    ) {
      continue;
    }

    matches.push({
      kind: 'unique',
      debitPendingSmsId: debit.id,
      creditPendingSmsId: credit.id,
      sourceAccountId: debit.accountId!,
      destinationAccountId: credit.accountId!,
      amountPaise: incoming.amountPaise,
      utrStatus: hasMatchingUtr ? 'matched' : 'unverified',
    });
  }

  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) return { kind: 'ambiguous' };
  return { kind: 'none' };
}
