import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { listAccounts, listCategories, listTransactions } from '../src/core/database/repositories';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  clearDecryptedVaultCache,
  ensureVaultKeyInitialized,
  getActiveVaultKeyMetadata,
  getVaultItemById,
  getVaultItemData,
  getVaultItemWithDecryptedFields,
  getVaultSessionState,
  getVaultSetting,
  insertVaultCategory,
  isVaultExplicitlyLocked,
  isVaultUnlocked,
  listAllVaultKeyMetadata,
  listVaultCategories,
  listVaultItems,
  lockVault,
  resetVaultSessionState,
  saveVaultItemWithFields,
  setVaultCipherDriver,
  setVaultSetting,
  UNCATEGORIZED_CATEGORY_ID,
  type VaultCipherDriver,
} from '../src/core/vault';
import {
  BACKUP_VERSION,
  createBackup,
  parseAndValidateBackup,
  restoreBackup,
  type BackupPayload,
} from '../src/services/backup/backup';
import {
  softwareLockVault,
  softwareResetVault,
  softwareVaultDriver,
} from './mocks/softwareVaultCipher';

async function createInitializedDb(): Promise<DbClient> {
  const db = await createSqlJsClient();
  await migrate(db);
  await seedIfEmpty(db);
  return db;
}

describe('Portable Vault Backup & Cross-Device Restore (Backup V2)', () => {
  let db: DbClient;

  beforeEach(async () => {
    softwareResetVault();
    clearDecryptedVaultCache();
    setVaultCipherDriver(softwareVaultDriver);
    resetVaultSessionState('auth_required');
    db = await createInitializedDb();
  });

  afterEach(() => {
    setVaultCipherDriver(softwareVaultDriver);
    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
  });

  it('1. V2 export includes all required Vault fields in readable portable form', async () => {
    await ensureVaultKeyInitialized(db);
    const customCat = await insertVaultCategory(db, 'Recovery Codes');

    const note = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Seed Phrase', categoryId: customCat.id, isArchived: true },
      { content: 'alpha beta gamma — unicode 🔐' },
    );
    const password = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'GitHub', categoryId: customCat.id },
      {
        username: 'dev@khisafe.local',
        password: 'correct-horse-battery',
        url: '',
        notes: '2FA on phone',
      },
    );
    const birthday = await saveVaultItemWithFields(
      db,
      {
        type: 'BIRTHDAY',
        title: 'Asha',
        categoryId: customCat.id,
        isDeleted: true,
        deletedAt: '2026-10-01T00:00:00.000Z',
      },
      {
        birth_date: '1994-05-14',
        reminder_enabled: '1',
        reminder_days_before: '3',
        birthday_day_enabled: '1',
      },
    );
    const reminder = await saveVaultItemWithFields(
      db,
      { type: 'REMINDER', title: 'Reminder', categoryId: customCat.id },
      {
        reminder_title: 'Renew insurance',
        notes: 'Private note',
        reminder_date: '2099-12-20',
        reminder_time: '09:00',
        notification_enabled: '1',
        advance_notification_enabled: '1',
        advance_days: '7',
        completed_at: '',
      },
    );
    await setVaultSetting(db, 'birthday_notifications_enabled', '0');

    const backup = await createBackup(db);
    expect(backup.version).toBe(BACKUP_VERSION);
    expect(backup.data.vault_items_portable).toHaveLength(4);

    const exportedNote = backup.data.vault_items_portable!.find((item) => item.id === note.id)!;
    expect(exportedNote).toMatchObject({
      id: note.id,
      type: 'NOTE',
      title: 'Seed Phrase',
      category_id: customCat.id,
      is_archived: 1,
      is_deleted: 0,
      deleted_at: null,
      fields: { content: 'alpha beta gamma — unicode 🔐' },
    });

    const exportedPassword = backup.data.vault_items_portable!.find(
      (item) => item.id === password.id,
    )!;
    expect(exportedPassword.fields).toEqual({
      username: 'dev@khisafe.local',
      password: 'correct-horse-battery',
      url: '',
      notes: '2FA on phone',
    });

    const exportedBirthday = backup.data.vault_items_portable!.find(
      (item) => item.id === birthday.id,
    )!;
    expect(exportedBirthday).toMatchObject({
      is_deleted: 1,
      deleted_at: '2026-10-01T00:00:00.000Z',
      fields: {
        birth_date: '1994-05-14',
        reminder_enabled: '1',
        reminder_days_before: '3',
        birthday_day_enabled: '1',
      },
    });
    expect(
      backup.data.vault_items_portable!.find((item) => item.id === reminder.id)?.fields,
    ).toEqual({
      reminder_title: 'Renew insurance',
      notes: 'Private note',
      reminder_date: '2099-12-20',
      reminder_time: '09:00',
      notification_enabled: '1',
      advance_notification_enabled: '1',
      advance_days: '7',
      completed_at: '',
    });
    expect(backup.data.vault_settings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'birthday_notifications_enabled', value: '0' }),
      ]),
    );
  });

  it('rejects malformed portable Reminder fields while accepting the generated field shape', async () => {
    const invalidFields: [string, string][] = [
      ['reminder_title', ' '],
      ['reminder_date', '2026-02-30'],
      ['reminder_time', '25:00'],
      ['notification_enabled', 'yes'],
      ['advance_notification_enabled', 'yes'],
      ['advance_days', '0'],
      ['completed_at', 'not-a-timestamp'],
    ];

    for (const [fieldKey, invalidValue] of invalidFields) {
      const backup = await createBackup(db);
      backup.data.vault_items_portable!.push({
        id: `invalid-reminder-${fieldKey}`,
        type: 'REMINDER',
        title: 'Reminder',
        category_id: null,
        is_archived: 0,
        is_deleted: 0,
        deleted_at: null,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
        fields: {
          reminder_title: 'Renew insurance',
          reminder_date: '2099-12-20',
          reminder_time: '09:00',
          notification_enabled: '1',
          advance_notification_enabled: '0',
          advance_days: '7',
          completed_at: '',
          [fieldKey]: invalidValue,
        },
      });

      expect(() => parseAndValidateBackup(JSON.stringify(backup))).toThrow(/Reminder/i);
    }

    const validBackup = await createBackup(db);
    validBackup.data.vault_items_portable!.push({
      id: 'valid-reminder',
      type: 'REMINDER',
      title: 'Reminder',
      category_id: null,
      is_archived: 0,
      is_deleted: 0,
      deleted_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z',
      fields: {
        reminder_title: 'Renew insurance',
        reminder_date: '2099-12-20',
        reminder_time: '09:00',
        notification_enabled: '1',
        advance_notification_enabled: '1',
        advance_days: '7',
        completed_at: '2026-12-01T12:30:00.000Z',
      },
    });
    expect(
      parseAndValidateBackup(JSON.stringify(validBackup)).data.vault_items_portable,
    ).toHaveLength(1);
  });

  it('2. export fails if Vault unlock fails or Vault is explicitly locked', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Locked Secret' },
      { content: 'cannot export while locked' },
    );

    await lockVault();
    await expect(createBackup(db)).rejects.toThrow(/Vault is locked/i);

    // Also test when session is not explicitly locked, but native/Keystore unlock rejects
    resetVaultSessionState('auth_required');
    softwareLockVault();
    setVaultCipherDriver({
      ...softwareVaultDriver,
      unlockVaultCrypto: async () => {
        throw new Error('VAULT_NOT_AUTHENTICATED');
      },
    });
    await expect(createBackup(db)).rejects.toThrow(/could not be unlocked/i);
  });

  it('3. export fails if any required field cannot be decrypted', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(db, { type: 'NOTE', title: 'Healthy' }, { content: 'ok' });
    const corrupted = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Corrupted' },
      { username: 'u', password: 'p' },
    );

    await db.run(
      `UPDATE vault_item_data SET auth_tag = 'AAAAAAAAAAAAAAAAAAAAAA==' WHERE item_id = ? AND field_key = 'password'`,
      [corrupted.id],
    );

    await expect(createBackup(db)).rejects.toThrow(/Failed to decrypt Vault field/i);
  });

  it('4. V2 export does not include device-specific wrapped key metadata or source ciphertext', async () => {
    await ensureVaultKeyInitialized(db);
    const keyMeta = await getActiveVaultKeyMetadata(db);
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Bank Login' },
      { password: 'my-secret-password' },
    );
    const cipherRow = await getVaultItemData(db, item.id, 'password');

    const backup = await createBackup(db);
    const rawBackupData = backup.data as Record<string, unknown>;
    expect(rawBackupData.vault_key_metadata).toBeUndefined();
    expect(rawBackupData.vault_item_data).toBeUndefined();
    expect(rawBackupData.vault_items).toBeUndefined();

    const json = JSON.stringify(backup);
    expect(json).not.toContain(keyMeta!.wrappedDek);
    expect(json).not.toContain(cipherRow!.ciphertext);
    expect(json).not.toContain(cipherRow!.authTag);
  });

  it('5. fresh installation creates a destination key and encrypts imported fields', async () => {
    await ensureVaultKeyInitialized(db);
    const sourceKeyMeta = await getActiveVaultKeyMetadata(db);
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Cloud Console' },
      { username: 'admin', password: 'device-a-password' },
    );
    const birthday = await saveVaultItemWithFields(
      db,
      { type: 'BIRTHDAY', title: 'Birthday' },
      {
        birth_date: '1994-12-20',
        reminder_enabled: '1',
        reminder_days_before: '7',
        birthday_day_enabled: '1',
      },
    );
    const reminder = await saveVaultItemWithFields(
      db,
      { type: 'REMINDER', title: 'Reminder' },
      {
        reminder_title: 'Restored reminder',
        notes: 'Private restored note',
        reminder_date: '2099-12-20',
        reminder_time: '09:00',
        notification_enabled: '1',
        advance_notification_enabled: '0',
        advance_days: '1',
        completed_at: '',
      },
    );
    const sourceCipher = await getVaultItemData(db, item.id, 'password');
    const rawBackup = JSON.stringify(await createBackup(db));

    // Simulate a completely different Android device / fresh reinstall
    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const destDb = await createSqlJsClient();
    await migrate(destDb);

    const parsed = parseAndValidateBackup(rawBackup);
    await restoreBackup(destDb, parsed);

    const destKeyMeta = await getActiveVaultKeyMetadata(destDb);
    expect(destKeyMeta).not.toBeNull();
    expect(destKeyMeta!.wrappedDek).not.toBe(sourceKeyMeta!.wrappedDek);

    const destCipher = await getVaultItemData(destDb, item.id, 'password');
    expect(destCipher).not.toBeNull();
    expect(destCipher!.ciphertext).not.toBe('device-a-password');
    expect(destCipher!.ciphertext).not.toBe(sourceCipher!.ciphertext);

    // Lock and re-unlock using only the destination Keystore to prove full persistence
    await lockVault();
    resetVaultSessionState('auth_required');
    const decrypted = await getVaultItemWithDecryptedFields(destDb, item.id);
    expect(decrypted?.fields).toEqual({
      username: 'admin',
      password: 'device-a-password',
    });
    expect((await getVaultItemWithDecryptedFields(destDb, birthday.id))?.fields).toEqual({
      birth_date: '1994-12-20',
      reminder_enabled: '1',
      reminder_days_before: '7',
      birthday_day_enabled: '1',
    });
    expect((await getVaultItemWithDecryptedFields(destDb, reminder.id))?.fields).toMatchObject({
      reminder_title: 'Restored reminder',
      notes: 'Private restored note',
      reminder_date: '2099-12-20',
    });
    expect((await getVaultItemWithDecryptedFields(destDb, reminder.id))?.fields).toEqual({
      reminder_title: 'Restored reminder',
      notes: 'Private restored note',
      reminder_date: '2099-12-20',
      reminder_time: '09:00',
      notification_enabled: '1',
      advance_notification_enabled: '0',
      advance_days: '1',
      completed_at: '',
    });
  });

  it('6. existing valid destination key is reused without replacement or rotation', async () => {
    // Export from Device A
    await ensureVaultKeyInitialized(db);
    const importedItem = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Imported Note' },
      { content: 'from device A' },
    );
    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    // Set up Device B with its own existing valid Vault key
    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const destDb = await createInitializedDb();
    await ensureVaultKeyInitialized(destDb);
    await saveVaultItemWithFields(destDb, { type: 'NOTE', title: 'Old Note' }, { content: 'old' });
    const existingDestKey = await getActiveVaultKeyMetadata(destDb);

    await restoreBackup(destDb, backup);

    const afterKey = await getActiveVaultKeyMetadata(destDb);
    expect(afterKey).toEqual(existingDestKey);
    expect(await listAllVaultKeyMetadata(destDb)).toHaveLength(1);

    const decrypted = await getVaultItemWithDecryptedFields(destDb, importedItem.id);
    expect(decrypted?.fields.content).toBe('from device A');
  });

  it('7. existing encrypted data with invalidated key is not overwritten', async () => {
    // Export from Device A
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(db, { type: 'NOTE', title: 'Incoming' }, { content: 'new' });
    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    // Device B has existing encrypted data, then its Keystore KEK is invalidated
    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const destDb = await createInitializedDb();
    await ensureVaultKeyInitialized(destDb);
    const existingItem = await saveVaultItemWithFields(
      destDb,
      { type: 'PASSWORD', title: 'Existing Secret' },
      { password: 'do-not-destroy' },
    );
    const existingKey = await getActiveVaultKeyMetadata(destDb);
    const existingCipher = await getVaultItemData(destDb, existingItem.id, 'password');

    softwareLockVault();
    resetVaultSessionState('auth_required');
    setVaultCipherDriver({
      ...softwareVaultDriver,
      unlockVaultCrypto: async () => {
        throw new Error('VAULT_KEY_INVALIDATED');
      },
    });

    await expect(restoreBackup(destDb, backup)).rejects.toThrow(
      /recovery or authentication required/i,
    );

    expect(await getActiveVaultKeyMetadata(destDb)).toEqual(existingKey);
    expect(await getVaultItemById(destDb, existingItem.id)).not.toBeNull();
    expect(await getVaultItemData(destDb, existingItem.id, 'password')).toEqual(existingCipher);
  });

  it('8. locked existing Vault does not get treated as fresh installation', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Backup Item' },
      { content: 'secret' },
    );
    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const destDb = await createInitializedDb();
    await ensureVaultKeyInitialized(destDb);
    const existingItem = await saveVaultItemWithFields(
      destDb,
      { type: 'NOTE', title: 'Locked Existing' },
      { content: 'keep-me' },
    );
    const existingKey = await getActiveVaultKeyMetadata(destDb);

    // Explicitly locked Vault
    await lockVault();
    await expect(restoreBackup(destDb, backup)).rejects.toThrow(/Vault is locked/i);
    expect(await isVaultUnlocked()).toBe(false);
    expect(await getActiveVaultKeyMetadata(destDb)).toEqual(existingKey);
    expect(await getVaultItemById(destDb, existingItem.id)).not.toBeNull();

    // Locked in native/session state where Keystore authentication is required
    softwareLockVault();
    resetVaultSessionState('auth_required');
    setVaultCipherDriver({
      ...softwareVaultDriver,
      unlockVaultCrypto: async () => {
        throw new Error('VAULT_NOT_AUTHENTICATED');
      },
    });
    await expect(restoreBackup(destDb, backup)).rejects.toThrow(
      /recovery or authentication required/i,
    );
    expect(await getActiveVaultKeyMetadata(destDb)).toEqual(existingKey);
    expect(await getVaultItemById(destDb, existingItem.id)).not.toBeNull();
  });

  it('11. invalid or incomplete backup payload is rejected', () => {
    const baseV2 = {
      format: 'khisafe-backup',
      version: BACKUP_VERSION,
      schemaVersion: 5,
      exportedAt: '2026-11-26T00:00:00.000Z',
      data: {
        accounts: [],
        categories: [],
        loans: [],
        transactions: [],
        loan_repayments: [],
        monthly_budgets: [],
        recurring_transactions: [],
        app_settings: [],
        pending_transactions: [],
        custom_sms_rules: [],
        loan_activities: [],
        loan_emi_schedules: [],
        loan_emi_entries: [],
        fixed_deposits: [],
        investment_modules: [],
        recurring_deposits: [],
        recurring_deposit_transactions: [],
        recurring_deposit_pending: [],
        investment_activities: [],
        mutual_funds: [],
        mf_transactions: [],
        mf_recurring_schedules: [],
        mf_pending_entries: [],
        mf_valuations: [],
        vault_categories: [],
        vault_items_portable: [],
        vault_settings: [],
      },
    };

    // Missing vault_items_portable
    const missingPortable = JSON.parse(JSON.stringify(baseV2));
    delete missingPortable.data.vault_items_portable;
    expect(() => parseAndValidateBackup(JSON.stringify(missingPortable))).toThrow(
      /missing vault_items_portable/i,
    );

    // Contains device-bound key metadata in V2
    const withDeviceKey = JSON.parse(JSON.stringify(baseV2));
    withDeviceKey.data.vault_key_metadata = [];
    expect(() => parseAndValidateBackup(JSON.stringify(withDeviceKey))).toThrow(
      /must not contain device-bound/i,
    );

    // Invalid item type
    const badType = JSON.parse(JSON.stringify(baseV2));
    badType.data.vault_items_portable = [
      {
        id: 'item-1',
        type: 'UNKNOWN',
        title: 'Test',
        category_id: null,
        is_archived: 0,
        is_deleted: 0,
        deleted_at: null,
        created_at: '2026-11-26T00:00:00.000Z',
        updated_at: '2026-11-26T00:00:00.000Z',
        fields: {},
      },
    ];
    expect(() => parseAndValidateBackup(JSON.stringify(badType))).toThrow(
      /Invalid Vault item type/i,
    );

    // Dangling category reference
    const danglingCat = JSON.parse(JSON.stringify(baseV2));
    danglingCat.data.vault_items_portable = [
      {
        id: 'item-1',
        type: 'NOTE',
        title: 'Test',
        category_id: 'nonexistent-cat',
        is_archived: 0,
        is_deleted: 0,
        deleted_at: null,
        created_at: '2026-11-26T00:00:00.000Z',
        updated_at: '2026-11-26T00:00:00.000Z',
        fields: { content: 'hi' },
      },
    ];
    expect(() => parseAndValidateBackup(JSON.stringify(danglingCat))).toThrow(
      /references missing category/i,
    );

    // Invalid field value type (non-string)
    const badFieldVal = JSON.parse(JSON.stringify(baseV2));
    badFieldVal.data.vault_items_portable = [
      {
        id: 'item-1',
        type: 'NOTE',
        title: 'Test',
        category_id: null,
        is_archived: 0,
        is_deleted: 0,
        deleted_at: null,
        created_at: '2026-11-26T00:00:00.000Z',
        updated_at: '2026-11-26T00:00:00.000Z',
        fields: { content: 12345 },
      },
    ];
    expect(() => parseAndValidateBackup(JSON.stringify(badFieldVal))).toThrow(
      /must have a string value/i,
    );
  });

  it('12. encryption preparation failure does not persist partial Vault data or orphaned key', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(db, { type: 'NOTE', title: 'First' }, { content: 'one' });
    await saveVaultItemWithFields(db, { type: 'NOTE', title: 'Second' }, { content: 'two' });
    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const destDb = await createSqlJsClient();
    await migrate(destDb);

    let encryptCalls = 0;
    const failingDriver: VaultCipherDriver = {
      ...softwareVaultDriver,
      encryptVaultField: async (itemId, fieldKey, plaintext) => {
        encryptCalls += 1;
        if (encryptCalls === 2) {
          throw new Error('simulated hardware encryption failure');
        }
        return softwareVaultDriver.encryptVaultField(itemId, fieldKey, plaintext);
      },
    };
    setVaultCipherDriver(failingDriver);

    await expect(restoreBackup(destDb, backup)).rejects.toThrow(
      /Vault restore aborted while encrypting imported fields/i,
    );

    expect(await listAllVaultKeyMetadata(destDb)).toHaveLength(0);
    expect(
      await listVaultItems(destDb, { includeArchived: true, includeDeleted: true }),
    ).toHaveLength(0);
    expect(await destDb.all('SELECT * FROM vault_item_data')).toHaveLength(0);
    expect(await isVaultUnlocked()).toBe(false);
  });

  it('13. restore failure does not replace destination key metadata or existing Vault items', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(db, { type: 'NOTE', title: 'Backup' }, { content: 'incoming' });
    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const destDb = await createInitializedDb();
    await ensureVaultKeyInitialized(destDb);
    const existingItem = await saveVaultItemWithFields(
      destDb,
      { type: 'PASSWORD', title: 'Original' },
      { password: 'original-password' },
    );
    const originalKey = await getActiveVaultKeyMetadata(destDb);

    // Inject a transaction-level failure (e.g., invalid account FK in transaction row)
    const brokenBackup: BackupPayload = {
      ...backup,
      data: {
        ...backup.data,
        transactions: [
          {
            id: 'tx-broken-fk',
            type: 'expense',
            amount_paise: 100,
            category_id: 'nonexistent-category',
            account_id: 'nonexistent-account',
            counterparty_account_id: null,
            payment_method: 'cash',
            local_date: '2026-11-26',
            note: null,
            merchant: null,
            loan_id: null,
            linked_transaction_id: null,
            created_at: '2026-11-26T00:00:00.000Z',
            updated_at: '2026-11-26T00:00:00.000Z',
            sms_fingerprint: null,
            sms_reference_hash: null,
            source_fingerprint: null,
            reference_hmac: null,
            dedupe_key: null,
          },
        ],
      },
    };

    await expect(restoreBackup(destDb, brokenBackup)).rejects.toThrow();

    expect(await getActiveVaultKeyMetadata(destDb)).toEqual(originalKey);
    expect((await getVaultItemWithDecryptedFields(destDb, existingItem.id))?.fields.password).toBe(
      'original-password',
    );
  });

  it('14. stable Vault item IDs, field keys, categories, timestamps, and values are preserved', async () => {
    await ensureVaultKeyInitialized(db);
    const cat = await insertVaultCategory(db, 'Work Credentials');
    const item = await saveVaultItemWithFields(
      db,
      {
        type: 'PASSWORD',
        title: 'VPN Gateway',
        categoryId: cat.id,
        isArchived: true,
      },
      {
        username: 'ops-admin',
        password: 'p@ss!word#2026',
        url: 'https://vpn.internal.example',
        notes: '',
      },
    );
    await setVaultSetting(db, 'birthday_notifications_enabled', '1');

    const serialized = JSON.stringify(await createBackup(db));
    const parsed = parseAndValidateBackup(serialized);

    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await restoreBackup(destDb, parsed);

    const restoredCategories = await listVaultCategories(destDb);
    expect(restoredCategories.find((c) => c.id === cat.id)?.name).toBe('Work Credentials');

    const restored = await getVaultItemWithDecryptedFields(destDb, item.id);
    expect(restored).not.toBeNull();
    expect(restored!.item).toMatchObject({
      id: item.id,
      type: 'PASSWORD',
      title: 'VPN Gateway',
      categoryId: cat.id,
      isArchived: true,
      isDeleted: false,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    });
    expect(restored!.fields).toEqual({
      username: 'ops-admin',
      password: 'p@ss!word#2026',
      url: 'https://vpn.internal.example',
      notes: '',
    });
    expect(await getVaultSetting(destDb, 'birthday_notifications_enabled')).toBe('1');
  });

  it('20. fresh installation respects explicit Vault lock for Vault restore while permitting empty-vault finance restore', async () => {
    await ensureVaultKeyInitialized(db);
    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Portable Secret' },
      { content: 'abc' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const freshDb = await createInitializedDb();
    const freshAccount = (await listAccounts(freshDb))[0]!;
    const freshCategory = (await listCategories(freshDb, 'expense'))[0]!;

    // User explicitly locks Vault on fresh installation
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);

    await expect(restoreBackup(freshDb, v2Backup)).rejects.toThrow(/Vault is locked/i);
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(getVaultSessionState()).toBe('explicitly_locked');
    expect(await isVaultUnlocked()).toBe(false);
    expect(await listAllVaultKeyMetadata(freshDb)).toHaveLength(0);
    expect(
      await listVaultItems(freshDb, { includeArchived: true, includeDeleted: true }),
    ).toHaveLength(0);

    // Empty-vault finance restore remains allowed without altering explicit lock state
    const financeOnly: BackupPayload = {
      format: 'khisafe-backup',
      version: BACKUP_VERSION,
      schemaVersion: 5,
      exportedAt: '2026-11-26T00:00:00.000Z',
      data: {
        accounts: [
          {
            id: freshAccount.id,
            name: freshAccount.name,
            type: freshAccount.type,
            opening_balance_paise: 5000,
            credit_limit_paise: null,
            is_archived: 0,
            billing_cycle_closing_day: null,
            payment_due_day: null,
            advance_reminder_enabled: 0,
            reminder_days_before: 3,
            due_date_reminder_enabled: 0,
            created_at: freshAccount.createdAt,
            updated_at: freshAccount.updatedAt,
          },
        ],
        categories: [
          {
            id: freshCategory.id,
            name: freshCategory.name,
            kind: freshCategory.kind,
            icon: freshCategory.icon,
            color: freshCategory.color,
            is_archived: 0,
            sort_order: 0,
            created_at: freshCategory.createdAt,
            updated_at: freshCategory.updatedAt,
          },
        ],
        loans: [],
        transactions: [
          {
            id: 'tx-finance-while-vault-locked',
            type: 'expense',
            amount_paise: 1200,
            category_id: freshCategory.id,
            account_id: freshAccount.id,
            counterparty_account_id: null,
            payment_method: 'cash',
            local_date: '2026-11-26',
            note: null,
            merchant: null,
            loan_id: null,
            linked_transaction_id: null,
            created_at: '2026-11-26T00:00:00.000Z',
            updated_at: '2026-11-26T00:00:00.000Z',
            sms_fingerprint: null,
            sms_reference_hash: null,
            source_fingerprint: null,
            reference_hmac: null,
            dedupe_key: null,
          },
        ],
        loan_repayments: [],
        monthly_budgets: [],
        recurring_transactions: [],
        app_settings: [],
        pending_transactions: [],
        custom_sms_rules: [],
        loan_activities: [],
        loan_emi_schedules: [],
        loan_emi_entries: [],
        fixed_deposits: [],
        investment_modules: [],
        recurring_deposits: [],
        recurring_deposit_transactions: [],
        recurring_deposit_pending: [],
        investment_activities: [],
        mutual_funds: [],
        mf_transactions: [],
        mf_recurring_schedules: [],
        mf_pending_entries: [],
        mf_valuations: [],
        vault_categories: [],
        vault_items_portable: [],
        vault_settings: [],
      },
    };

    await restoreBackup(freshDb, financeOnly);
    expect((await listTransactions(freshDb)).map((t) => t.id)).toEqual([
      'tx-finance-while-vault-locked',
    ]);
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(getVaultSessionState()).toBe('explicitly_locked');
  });

  it('21. category validation enforces array schema, rejects dangling categories, and allows empty categories with uncategorized items', async () => {
    const baseV2 = {
      format: 'khisafe-backup',
      version: BACKUP_VERSION,
      schemaVersion: 5,
      exportedAt: '2026-11-26T00:00:00.000Z',
      data: {
        accounts: [],
        categories: [],
        loans: [],
        transactions: [],
        loan_repayments: [],
        monthly_budgets: [],
        recurring_transactions: [],
        app_settings: [],
        pending_transactions: [],
        custom_sms_rules: [],
        loan_activities: [],
        loan_emi_schedules: [],
        loan_emi_entries: [],
        fixed_deposits: [],
        investment_modules: [],
        recurring_deposits: [],
        recurring_deposit_transactions: [],
        recurring_deposit_pending: [],
        investment_activities: [],
        mutual_funds: [],
        mf_transactions: [],
        mf_recurring_schedules: [],
        mf_pending_entries: [],
        mf_valuations: [],
        vault_categories: [] as unknown[],
        vault_items_portable: [
          {
            id: 'uncat-item-1',
            type: 'NOTE',
            title: 'Uncategorized Note',
            category_id: null as string | null,
            is_archived: 0,
            is_deleted: 0,
            deleted_at: null,
            created_at: '2026-11-26T00:00:00.000Z',
            updated_at: '2026-11-26T00:00:00.000Z',
            fields: { content: 'plain value' },
          },
        ],
        vault_settings: [],
      },
    };

    // 1. Missing vault_categories
    const missingCategories = JSON.parse(JSON.stringify(baseV2));
    delete missingCategories.data.vault_categories;
    expect(() => parseAndValidateBackup(JSON.stringify(missingCategories))).toThrow(
      /missing vault_categories/i,
    );
    await expect(restoreBackup(db, missingCategories)).rejects.toThrow(/missing vault_categories/i);

    // 2. Non-array vault_categories
    const nonArrayCategories = JSON.parse(JSON.stringify(baseV2));
    nonArrayCategories.data.vault_categories = { id: 'bad' };
    expect(() => parseAndValidateBackup(JSON.stringify(nonArrayCategories))).toThrow(
      /missing vault_categories/i,
    );

    // 3. Item referencing nonexistent category
    const danglingCategory = JSON.parse(JSON.stringify(baseV2));
    danglingCategory.data.vault_items_portable[0].category_id = 'missing-category-id';
    expect(() => parseAndValidateBackup(JSON.stringify(danglingCategory))).toThrow(
      /references missing category/i,
    );

    // 4. Valid empty vault_categories with uncategorized item (category_id: null)
    const validEmptyCats = parseAndValidateBackup(JSON.stringify(baseV2));
    softwareResetVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await restoreBackup(destDb, validEmptyCats);

    const restored = await getVaultItemWithDecryptedFields(destDb, 'uncat-item-1');
    expect(restored?.item.categoryId).toBe(UNCATEGORIZED_CATEGORY_ID);
    expect(restored?.fields.content).toBe('plain value');
    // Default categories are still seeded when backup supplies empty vault_categories
    expect((await listVaultCategories(destDb)).length).toBeGreaterThan(0);
  });
});
