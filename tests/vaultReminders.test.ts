import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import {
  saveVaultItemWithFields,
  getVaultItemWithDecryptedFields,
} from '../src/core/vault/services/vaultService';
import {
  reminderDateTime,
  reminderStatus,
  validateReminderAdvanceDays,
} from '../src/features/vault/services/reminders';
import {
  buildVaultReminderSchedules,
  type VaultReminderInput,
} from '../src/core/notifications/notificationReminders';
import { ensureVaultKeyInitialized } from '../src/core/vault/services/vaultKeyService';
import { softwareResetVault } from './mocks/softwareVaultCipher';

describe('Vault Reminders', () => {
  it('stores Reminder fields through existing Vault encryption', async () => {
    softwareResetVault();
    const db = await createSqlJsClient();
    await migrate(db);
    await ensureVaultKeyInitialized(db);
    const reminder = await saveVaultItemWithFields(
      db,
      { type: 'REMINDER', title: 'Reminder' },
      {
        reminder_title: 'Renew insurance',
        notes: 'Policy 123',
        reminder_date: '2099-12-20',
        reminder_time: '09:00',
        notification_enabled: '1',
        advance_notification_enabled: '1',
        advance_days: '7',
        completed_at: '',
      },
    );
    expect((await getVaultItemWithDecryptedFields(db, reminder.id))?.fields).toMatchObject({
      reminder_title: 'Renew insurance',
      notes: 'Policy 123',
      reminder_date: '2099-12-20',
      reminder_time: '09:00',
    });
  });

  it('derives upcoming, overdue and completed states', () => {
    const now = new Date('2026-12-01T10:00:00');
    expect(reminderStatus('2026-12-02', '09:00', null, now)).toBe('upcoming');
    expect(reminderStatus('2026-12-01', '09:00', null, now)).toBe('overdue');
    expect(reminderStatus('2026-11-01', '09:00', '2026-11-01T10:00:00Z', now)).toBe('completed');
    expect(reminderDateTime('2026-12-20', '09:30').getMinutes()).toBe(30);
  });

  it('plans main and optional advance notifications without title leakage', () => {
    const input: VaultReminderInput = {
      reminderId: 'reminder-1',
      title: 'Renew insurance',
      reminderDate: '2099-12-20',
      reminderTime: '09:00',
      notificationEnabled: true,
      advanceNotificationEnabled: true,
      advanceDays: 7,
      completedAt: null,
    };
    const plans = buildVaultReminderSchedules({
      reminders: [input],
      now: new Date('2099-12-01T00:00:00'),
    });
    expect(plans).toHaveLength(2);
    expect(plans.map((plan) => plan.key)).toEqual([
      'vault_reminder:reminder-1:main',
      'vault_reminder:reminder-1:advance',
    ]);
    expect(plans.every((plan) => plan.title === 'Renew insurance')).toBe(true);
    expect(
      buildVaultReminderSchedules({
        reminders: [{ ...input, advanceNotificationEnabled: false }],
        now: new Date('2099-12-01T00:00:00'),
      }),
    ).toHaveLength(1);
    expect(
      buildVaultReminderSchedules({
        reminders: [input],
        now: new Date('2099-12-19T10:00:00'),
      }).map((plan) => plan.kind),
    ).toEqual(['main']);
  });

  it('cancels planning for completed and disabled reminders and validates 1–30 days', () => {
    const input: VaultReminderInput = {
      reminderId: 'reminder-2',
      title: 'Task',
      reminderDate: '2099-12-20',
      reminderTime: '09:00',
      notificationEnabled: true,
      advanceNotificationEnabled: true,
      advanceDays: 1,
      completedAt: null,
    };
    expect(
      buildVaultReminderSchedules({
        reminders: [
          { ...input, completedAt: '2099-12-01T00:00:00Z' },
          { ...input, reminderId: 'disabled', notificationEnabled: false },
        ],
        now: new Date('2099-12-01T00:00:00'),
      }),
    ).toEqual([]);
    expect(validateReminderAdvanceDays(1)).toBe(1);
    expect(validateReminderAdvanceDays(30)).toBe(30);
    expect(() => validateReminderAdvanceDays(0)).toThrow();
    expect(() => validateReminderAdvanceDays(31)).toThrow();
  });
});
