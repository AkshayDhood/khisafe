import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { NativeModules } from 'react-native';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import {
  setHideAmounts,
  setSmsAutoAddTransactionsEnabled,
  setSmsDetectionEnabled,
} from '../src/core/database/repositories/settings';
import {
  autoAddSmsTransaction,
  approvePendingTransaction,
  type ConfirmPendingTransactionInput,
} from '../src/core/database/repositories/smsReview';
import {
  createTransaction,
  deleteTransaction,
  listTransactions,
  refreshWidgetAfterCommit,
  updateTransaction,
} from '../src/core/database/repositories/transactions';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';

declare const require: (id: string) => unknown;
declare const __dirname: string;

const fs = require('node:fs') as {
  existsSync: (targetPath: string) => boolean;
  mkdtempSync: (prefix: string) => string;
  readFileSync: (targetPath: string, encoding: string) => string;
  writeFileSync: (targetPath: string, data: string, encoding: string) => void;
  rmSync: (targetPath: string, options: { recursive?: boolean; force?: boolean }) => void;
};
const os = require('node:os') as {
  tmpdir: () => string;
};
const path = require('node:path') as {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
};

const ROOT_DIR = path.resolve(__dirname, '..');
const WIDGET_PLUGIN_PATH = path.join(ROOT_DIR, 'plugins', 'android', 'withKhisafeWidgets.js');

type WidgetPluginModule = ((config: Record<string, unknown>) => Record<string, unknown>) & {
  registerWidgetPackage: (mainApplicationPath: string, packageName: string) => void;
};

describe('Android widget registration and refresh reliability (H1)', () => {
  const nativeModulesRecord = NativeModules as Record<string, unknown>;
  let originalWidgetModule: unknown;
  let refreshWidgetMock: jest.Mock;
  let db: DbClient;
  let bankAccountId: string;
  let expenseCategoryId: string;
  let tempDirs: string[];

  beforeEach(async () => {
    originalWidgetModule = nativeModulesRecord.WidgetModule;
    refreshWidgetMock = jest.fn();
    nativeModulesRecord.WidgetModule = { refreshWidget: refreshWidgetMock };
    tempDirs = [];

    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await createAccount(db, {
      name: 'Bank Account',
      type: 'bank',
      openingBalancePaise: 0,
    });

    const bank = (await listAccounts(db)).find((account) => account.type === 'bank');
    const category = (await listCategories(db)).find(
      (candidate) => candidate.kind === 'expense' && !candidate.isArchived,
    );
    if (!bank || !category) {
      throw new Error('Seed database did not provide expected bank account and expense category');
    }
    bankAccountId = bank.id;
    expenseCategoryId = category.id;
  });

  afterEach(() => {
    if (originalWidgetModule === undefined) {
      delete nativeModulesRecord.WidgetModule;
    } else {
      nativeModulesRecord.WidgetModule = originalWidgetModule;
    }
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defines WidgetPackage exposing WidgetModule and copies + registers it idempotently in MainApplication.kt', () => {
    const widgetPackageSource = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'widget', 'module', 'WidgetPackage.kt'),
      'utf8',
    );
    const widgetModuleSource = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'widget', 'module', 'WidgetModule.kt'),
      'utf8',
    );

    expect(widgetPackageSource).toContain('package __PACKAGE__.widget.module');
    expect(widgetPackageSource).toContain('class WidgetPackage : ReactPackage');
    expect(widgetPackageSource).toContain('listOf(WidgetModule(reactContext))');
    expect(widgetModuleSource).toContain('@ReactMethod');
    expect(widgetModuleSource).toContain('fun refreshWidget()');
    expect(widgetModuleSource).toContain('ExpenseWidgetProvider.updateWidgets');
    expect(widgetModuleSource).toContain('catch (_: Exception)');

    const withKhisafeWidgets = require(WIDGET_PLUGIN_PATH) as WidgetPluginModule;
    expect(typeof withKhisafeWidgets.registerWidgetPackage).toBe('function');

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'khisafe-widget-plugin-'));
    tempDirs.push(tempRoot);
    const mainApplicationPath = path.join(tempRoot, 'MainApplication.kt');

    fs.writeFileSync(
      mainApplicationPath,
      [
        'package com.khisafe.app.dev',
        '',
        'import expo.modules.ExpoReactHostFactory',
        'import com.khisafe.app.widget.module.WidgetPackage',
        'import com.khisafe.app.dev.security.KhisafeAuthPackage',
        '',
        'class MainApplication {',
        '  val packages =',
        '    PackageList(this).packages.apply {',
        '      add(KhisafeAuthPackage())',
        '    }',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );

    withKhisafeWidgets.registerWidgetPackage(mainApplicationPath, 'com.khisafe.app.dev');
    withKhisafeWidgets.registerWidgetPackage(mainApplicationPath, 'com.khisafe.app.dev');

    const updatedMainApplication = fs.readFileSync(mainApplicationPath, 'utf8');
    expect(updatedMainApplication).not.toContain('com.khisafe.app.widget.module.WidgetPackage');
    expect(
      updatedMainApplication.match(/import com\.khisafe\.app\.dev\.widget\.module\.WidgetPackage/g),
    ).toHaveLength(1);
    expect(updatedMainApplication.match(/add\(WidgetPackage\(\)\)/g)).toHaveLength(1);
  });

  it('generates and keeps prebuild Android MainApplication.kt and WidgetPackage.kt aligned', () => {
    const pluginSource = fs.readFileSync(WIDGET_PLUGIN_PATH, 'utf8');
    expect(pluginSource).toContain('path.join("module", "WidgetPackage.kt")');
    expect(pluginSource).toContain('registerWidgetPackage(');

    const generatedMainApp = path.join(
      ROOT_DIR,
      'android',
      'app',
      'src',
      'main',
      'java',
      'com',
      'khisafe',
      'app',
      'dev',
      'MainApplication.kt',
    );
    const generatedWidgetPackage = path.join(
      ROOT_DIR,
      'android',
      'app',
      'src',
      'main',
      'java',
      'com',
      'khisafe',
      'app',
      'dev',
      'widget',
      'module',
      'WidgetPackage.kt',
    );

    if (fs.existsSync(generatedMainApp)) {
      const mainAppContent = fs.readFileSync(generatedMainApp, 'utf8');
      expect(mainAppContent).toContain('import com.khisafe.app.dev.widget.module.WidgetPackage');
      expect(mainAppContent).toContain('add(WidgetPackage())');
      expect(
        mainAppContent.match(/import com\.khisafe\.app\.dev\.widget\.module\.WidgetPackage/g),
      ).toHaveLength(1);
      expect(mainAppContent.match(/add\(WidgetPackage\(\)\)/g)).toHaveLength(1);

      expect(fs.existsSync(generatedWidgetPackage)).toBe(true);
      const widgetPkgContent = fs.readFileSync(generatedWidgetPackage, 'utf8');
      expect(widgetPkgContent).toContain('package com.khisafe.app.dev.widget.module');
      expect(widgetPkgContent).toContain('listOf(WidgetModule(reactContext))');
    }
  });

  it('uses an hourly fallback interval and preserves locked-state privacy and SQL totals in widget config', () => {
    const widgetInfoXml = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'res', 'xml', 'expense_widget_info.xml'),
      'utf8',
    );
    expect(widgetInfoXml).toContain('android:updatePeriodMillis="3600000"');

    const providerKt = fs.readFileSync(
      path.join(
        ROOT_DIR,
        'plugins',
        'android',
        'native',
        'widget',
        'providers',
        'ExpenseWidgetProvider.kt',
      ),
      'utf8',
    );
    expect(providerKt).toContain("key = 'hide_amounts' AND value = '1'");
    expect(providerKt).toContain('"₹••••"');
    expect(providerKt).toContain(
      "CASE WHEN type = 'expense' THEN amount_paise WHEN type = 'refund' THEN -amount_paise ELSE 0 END",
    );
    expect(providerKt).not.toContain('Biometric');
    expect(providerKt).toContain('fun refreshAll(context: Context)');
  });

  it('calls ExpenseWidgetProvider.refreshAll(context) in BankSmsReceiver only after committed auto-added transactions', () => {
    const receiverKt = fs.readFileSync(
      path.join(ROOT_DIR, 'plugins', 'android', 'native', 'sms', 'receiver', 'BankSmsReceiver.kt'),
      'utf8',
    );

    expect(receiverKt).toContain('import __PACKAGE__.widget.providers.ExpenseWidgetProvider');

    const postCommitStart = receiverKt.indexOf('if (!hasCommittedAutoAddedEntry(');
    const insertedReturn = receiverKt.indexOf(
      'return SmsProcessingResult(SmsProcessingDisposition.INSERTED, autoAdded = autoAdded)',
    );
    expect(postCommitStart).toBeGreaterThan(-1);
    expect(insertedReturn).toBeGreaterThan(postCommitStart);

    const postCommitBlock = receiverKt.slice(postCommitStart, insertedReturn);
    expect(postCommitBlock).toContain('if (autoAdded)');
    expect(postCommitBlock).toContain('ExpenseWidgetProvider.refreshAll(context)');

    const autoAddedBranch = postCommitBlock.slice(postCommitBlock.lastIndexOf('if (autoAdded)'));
    const pendingBranch = autoAddedBranch.slice(autoAddedBranch.indexOf('} else {'));
    expect(pendingBranch).not.toContain('ExpenseWidgetProvider.refreshAll');
    expect(pendingBranch).toContain('notifyTransactionReady');
  });

  it('routes JS refreshWidgetAfterCommit() safely across normal, missing, incomplete, and throwing WidgetModule states', async () => {
    refreshWidgetAfterCommit();
    expect(refreshWidgetMock).toHaveBeenCalledTimes(1);

    // Preserves `this` context for native module call and handles rejected promises silently
    let boundReceiver: unknown;
    const rejectingWidgetModule = {
      refreshWidget(this: unknown) {
        boundReceiver = this;
        return Promise.reject(new Error('Native async bridge rejection'));
      },
    };
    nativeModulesRecord.WidgetModule = rejectingWidgetModule;
    expect(() => refreshWidgetAfterCommit()).not.toThrow();
    expect(boundReceiver).toBe(rejectingWidgetModule);
    await Promise.resolve();

    // Native module missing
    delete nativeModulesRecord.WidgetModule;
    expect(() => refreshWidgetAfterCommit()).not.toThrow();

    // Native module present without refreshWidget function
    nativeModulesRecord.WidgetModule = {};
    expect(() => refreshWidgetAfterCommit()).not.toThrow();
    nativeModulesRecord.WidgetModule = { refreshWidget: 'not-a-function' };
    expect(() => refreshWidgetAfterCommit()).not.toThrow();

    // Native refreshWidget throws synchronously
    const throwingRefresh = jest.fn(() => {
      throw new Error('AppWidgetManager unavailable');
    });
    nativeModulesRecord.WidgetModule = { refreshWidget: throwingRefresh };
    expect(() => refreshWidgetAfterCommit()).not.toThrow();
    expect(throwingRefresh).toHaveBeenCalledTimes(1);
  });

  it('keeps committed transactions and post-commit callers successful even when widget refresh throws', async () => {
    const throwingRefresh = jest.fn(() => {
      throw new Error('Widget refresh failed');
    });
    nativeModulesRecord.WidgetModule = { refreshWidget: throwingRefresh };

    const created = await createTransaction(db, {
      type: 'expense',
      amountPaise: 27500,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2025-02-14',
      note: 'Dinner',
      merchant: 'Bistro',
    });
    expect(throwingRefresh).toHaveBeenCalledTimes(1);

    await updateTransaction(db, created.id, {
      type: 'expense',
      amountPaise: 30000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2025-02-14',
      note: 'Dinner updated',
      merchant: 'Bistro',
    });
    expect(throwingRefresh).toHaveBeenCalledTimes(2);

    await setHideAmounts(db, true);
    expect(throwingRefresh).toHaveBeenCalledTimes(3);

    const committedBeforeDelete = await listTransactions(db);
    expect(committedBeforeDelete.find((tx) => tx.id === created.id)?.amountPaise).toBe(30000);

    await deleteTransaction(db, created.id);
    expect(throwingRefresh).toHaveBeenCalledTimes(4);
    expect((await listTransactions(db)).find((tx) => tx.id === created.id)).toBeUndefined();
  });

  it('refreshes widget after committed expense, refund, edit, and delete operations, and not on rolled-back or no-op calls', async () => {
    const expense = await createTransaction(db, {
      type: 'expense',
      amountPaise: 45000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2025-02-10',
      note: 'Lunch',
      merchant: 'Cafe',
    });
    expect(refreshWidgetMock).toHaveBeenCalledTimes(1);

    await updateTransaction(db, expense.id, {
      type: 'expense',
      amountPaise: 52000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2025-02-10',
      note: 'Lunch updated',
      merchant: 'Cafe',
    });
    expect(refreshWidgetMock).toHaveBeenCalledTimes(2);

    const refund = await createTransaction(db, {
      type: 'refund',
      amountPaise: 12000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2025-02-11',
      note: 'Partial refund',
      merchant: 'Cafe',
      linkedTransactionId: expense.id,
    });
    expect(refreshWidgetMock).toHaveBeenCalledTimes(3);

    // Rolled back / validation-failed update must NOT refresh the widget
    await expect(
      updateTransaction(db, refund.id, {
        type: 'refund',
        amountPaise: 999999,
        categoryId: expenseCategoryId,
        accountId: bankAccountId,
        counterpartyAccountId: null,
        paymentMethod: 'upi',
        localDate: '2025-02-11',
        note: 'Too large',
        merchant: 'Cafe',
        linkedTransactionId: expense.id,
      }),
    ).rejects.toThrow();
    expect(refreshWidgetMock).toHaveBeenCalledTimes(3);

    // Deleting an expense that still has a linked refund must fail without refreshing
    await expect(deleteTransaction(db, expense.id)).rejects.toThrow();
    expect(refreshWidgetMock).toHaveBeenCalledTimes(3);

    // Deleting a non-existent transaction must not emit an unnecessary refresh
    await deleteTransaction(db, 'missing-tx-id');
    expect(refreshWidgetMock).toHaveBeenCalledTimes(3);

    // Simulated mid-transaction database error must not refresh
    await expect(
      createTransaction(db, {
        type: 'expense',
        amountPaise: 1000,
        categoryId: 'nonexistent-category-id',
        accountId: bankAccountId,
        counterpartyAccountId: null,
        paymentMethod: 'upi',
        localDate: '2025-02-11',
        note: null,
        merchant: null,
      }),
    ).rejects.toThrow();
    expect(refreshWidgetMock).toHaveBeenCalledTimes(3);

    await deleteTransaction(db, refund.id);
    expect(refreshWidgetMock).toHaveBeenCalledTimes(4);

    await deleteTransaction(db, expense.id);
    expect(refreshWidgetMock).toHaveBeenCalledTimes(5);
  });

  it('refreshes widget on SMS confirmation, SMS auto-add commit, and hide_amounts toggle, skipping duplicates/failures', async () => {
    const smsInput: ConfirmPendingTransactionInput = {
      type: 'expense',
      amountPaise: 32500,
      localDate: '2025-02-12',
      localTime: '14:30',
      merchant: 'Metro',
      paymentMethod: 'upi',
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    };

    const timestamp = '2025-02-12T09:00:00.000Z';
    await db.run(
      `INSERT INTO pending_transactions (
        id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
        local_date, local_time, transaction_datetime, merchant, payment_method, confidence,
        category_id, account_id, counterparty_account_id, linked_transaction_id, status,
        transaction_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'pending-widget-1',
        'fp-widget-1',
        'REF1',
        'XXXX1234',
        'expense',
        32500,
        '2025-02-12',
        '14:30',
        '2025-02-12T14:30:00',
        'Metro',
        'upi',
        95,
        expenseCategoryId,
        bankAccountId,
        null,
        null,
        'pending',
        null,
        timestamp,
        timestamp,
      ],
    );

    await approvePendingTransaction(db, 'pending-widget-1', smsInput);
    expect(refreshWidgetMock).toHaveBeenCalledTimes(1);

    // Re-confirming a consumed review item fails and must not refresh.
    await expect(approvePendingTransaction(db, 'pending-widget-1', smsInput)).rejects.toThrow();
    expect(refreshWidgetMock).toHaveBeenCalledTimes(1);

    await setSmsDetectionEnabled(db, true);
    await setSmsAutoAddTransactionsEnabled(db, true);

    const autoAddInput = {
      ...smsInput,
      amountPaise: smsInput.amountPaise + 100,
      localTime: '15:00:00',
      merchant: 'Auto Add Coffee',
    };
    const autoAdded = await autoAddSmsTransaction(db, 'fp-widget-auto-1', autoAddInput);
    expect(autoAdded).not.toBeNull();
    expect(refreshWidgetMock).toHaveBeenCalledTimes(2);

    // Duplicate SMS fingerprint is ignored and must not refresh
    const duplicate = await autoAddSmsTransaction(db, 'fp-widget-auto-1', autoAddInput);
    expect(duplicate).toBeNull();
    expect(refreshWidgetMock).toHaveBeenCalledTimes(2);

    await setHideAmounts(db, true);
    expect(refreshWidgetMock).toHaveBeenCalledTimes(3);
  });
});
