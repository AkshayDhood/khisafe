import { describe, expect, it } from '@jest/globals';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as { readFileSync: (filePath: string, encoding: string) => string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require('path') as { join: (...segments: string[]) => string };

const mainContentPath = path.join(
  (globalThis as unknown as { process: { cwd: () => string } }).process.cwd(),
  'src',
  'presentation',
  'KhisafeMainContent.tsx',
);
const source = fs.readFileSync(mainContentPath, 'utf8');

function extractBlock(marker: string, endMarker: string): string {
  const start = source.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf(endMarker, start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe('Clear All Finance & Vault loading, success, and error feedback', () => {
  const financeBlock = extractBlock(
    'const confirmClearFinancialData = () => {',
    'const confirmClearVaultData = () => {',
  );
  const vaultBlock = extractBlock(
    'const confirmClearVaultData = () => {',
    'async function startTransactionForm',
  );
  const modalBlock = extractBlock(
    'const modalMessage = clearingFinanceData',
    '<ActivityIndicator size="large" color={colors.accent} />',
  );

  it('guards both clear-all flows against duplicate and concurrent submissions', () => {
    for (const block of [financeBlock, vaultBlock]) {
      expect(block.match(/clearingFinanceDataRef\.current \|\| clearingVaultDataRef\.current/g)).toHaveLength(2);
    }
    expect(financeBlock).toContain('clearingFinanceDataRef.current = true;');
    expect(financeBlock).toContain('setClearingFinanceData(true);');
    expect(vaultBlock).toContain('clearingVaultDataRef.current = true;');
    expect(vaultBlock).toContain('setClearingVaultData(true);');
  });

  it('shows loading immediately in the non-dismissible Restore Modal with exact messages', () => {
    expect(modalBlock).toContain("clearingFinanceData\n          ? 'Clearing finance data...'");
    expect(modalBlock).toContain("clearingVaultData\n            ? 'Clearing Vault data...'");
    expect(modalBlock).toContain('presentationStyle="overFullScreen"');
    expect(modalBlock).toContain('onRequestClose={() => {}}');
    expect(modalBlock).toContain('accessibilityState={{ busy: true }}');
  });

  it('awaits DB clear and cleanup before setting cleared=true, resets loading in finally, and shows themed AppDialog success/error', () => {
    // Finance flow
    const financeClearPos = financeBlock.indexOf('await clearAllFinanceData(await openDatabase());');
    const financeRefreshPos = financeBlock.indexOf('await refresh();');
    const financeClearedPos = financeBlock.indexOf('cleared = true;');
    const financeFinallyPos = financeBlock.indexOf('} finally {');
    const financeSuccessPos = financeBlock.indexOf("'Finance data cleared successfully.'");
    expect(financeClearPos).toBeGreaterThan(-1);
    expect(financeRefreshPos).toBeGreaterThan(financeClearPos);
    expect(financeClearedPos).toBeGreaterThan(financeRefreshPos);
    expect(financeFinallyPos).toBeGreaterThan(financeClearedPos);
    expect(financeSuccessPos).toBeGreaterThan(financeFinallyPos);
    expect(financeBlock).toContain("variant: 'success'");
    expect(financeBlock).toContain("variant: 'error'");
    expect(financeBlock).not.toContain('dbAction(clearAllFinanceData)');

    // Vault flow
    const vaultClearPos = vaultBlock.indexOf('await clearAllVaultData(await openDatabase());');
    const vaultRefreshPos = vaultBlock.indexOf('await refreshVaultData();');
    const vaultClearedPos = vaultBlock.indexOf('cleared = true;');
    const vaultFinallyPos = vaultBlock.indexOf('} finally {');
    const vaultSuccessPos = vaultBlock.indexOf("'Vault data cleared successfully.'");
    expect(vaultClearPos).toBeGreaterThan(-1);
    expect(vaultRefreshPos).toBeGreaterThan(vaultClearPos);
    expect(vaultClearedPos).toBeGreaterThan(vaultRefreshPos);
    expect(vaultFinallyPos).toBeGreaterThan(vaultClearedPos);
    expect(vaultSuccessPos).toBeGreaterThan(vaultFinallyPos);
    expect(vaultBlock).toContain("variant: 'success'");
    expect(vaultBlock).toContain("variant: 'error'");
    expect(vaultBlock).not.toContain('dbAction(clearAllVaultData)');
  });

  it('preserves strict separation between finance clear and Vault clear', () => {
    expect(financeBlock).not.toContain('clearAllVaultData');
    expect(financeBlock).not.toContain('refreshVaultData');
    expect(financeBlock).not.toContain('store.vaultData');

    expect(vaultBlock).not.toContain('clearAllFinanceData');
    expect(vaultBlock).not.toContain('clearHomeData');
    expect(vaultBlock).not.toContain('clearTransactions');
    expect(vaultBlock).not.toContain('clearLoans');
    expect(vaultBlock).not.toContain('clearInvestments');
  });
});
