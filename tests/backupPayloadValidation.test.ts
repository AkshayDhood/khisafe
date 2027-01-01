import { describe, expect, it } from '@jest/globals';
import {
  validatePortableVaultItemsPayload,
  validateVaultCategoriesPayload,
  validateVaultSettingsPayload,
} from '../src/services/backup/backupPayloadValidation';
import { ValidationError } from '../src/shared/utils/validation';

const NOW = '2026-12-30T10:00:00.000Z';

describe('backupPayloadValidation', () => {
  describe('validateVaultCategoriesPayload', () => {
    it('accepts valid unique categories and returns their IDs', () => {
      const ids = validateVaultCategoriesPayload([
        { id: 'cat-1', name: 'Banking', created_at: NOW, updated_at: NOW },
        { id: 'cat-2', name: 'Work', created_at: NOW, updated_at: NOW },
      ]);
      expect([...ids]).toEqual(['cat-1', 'cat-2']);
    });

    it('rejects non-arrays, duplicates (ID or case-insensitive name), and missing timestamps', () => {
      expect(() => validateVaultCategoriesPayload('bad')).toThrow(ValidationError);
      expect(() => validateVaultCategoriesPayload([null])).toThrow(ValidationError);
      expect(() =>
        validateVaultCategoriesPayload([{ id: '', name: 'A', created_at: NOW, updated_at: NOW }]),
      ).toThrow(/missing an ID/i);
      expect(() =>
        validateVaultCategoriesPayload([
          { id: 'cat-1', name: 'A', created_at: NOW, updated_at: NOW },
          { id: 'cat-1', name: 'B', created_at: NOW, updated_at: NOW },
        ]),
      ).toThrow(/duplicate vault category IDs/i);
      expect(() =>
        validateVaultCategoriesPayload([
          { id: 'cat-1', name: 'Banking', created_at: NOW, updated_at: NOW },
          { id: 'cat-2', name: 'banking', created_at: NOW, updated_at: NOW },
        ]),
      ).toThrow(/duplicate vault category names/i);
      expect(() =>
        validateVaultCategoriesPayload([
          { id: 'cat-1', name: 'A', created_at: '', updated_at: NOW },
        ]),
      ).toThrow(/created_at/i);
      expect(() =>
        validateVaultCategoriesPayload([
          { id: 'cat-1', name: 'A', created_at: NOW, updated_at: '' },
        ]),
      ).toThrow(/updated_at/i);
    });
  });

  describe('validateVaultSettingsPayload', () => {
    it('accepts valid string settings', () => {
      expect(() =>
        validateVaultSettingsPayload([
          { key: 'reminder_days_before', value: '7', created_at: NOW, updated_at: NOW },
        ]),
      ).not.toThrow();
    });

    it('rejects invalid container, non-string values, and missing timestamps', () => {
      expect(() => validateVaultSettingsPayload({})).toThrow(ValidationError);
      expect(() => validateVaultSettingsPayload([null])).toThrow(ValidationError);
      expect(() =>
        validateVaultSettingsPayload([
          {
            key: 'reminder_days_before',
            value: 7 as unknown as string,
            created_at: NOW,
            updated_at: NOW,
          },
        ]),
      ).toThrow(/must be a string/i);
      expect(() =>
        validateVaultSettingsPayload([
          { key: 'reminder_days_before', value: '7', created_at: '', updated_at: NOW },
        ]),
      ).toThrow(/created_at/i);
      expect(() =>
        validateVaultSettingsPayload([
          { key: 'reminder_days_before', value: '7', created_at: NOW, updated_at: '' },
        ]),
      ).toThrow(/updated_at/i);
    });
  });

  describe('validatePortableVaultItemsPayload', () => {
    const validItem = {
      id: 'item-1',
      type: 'PASSWORD',
      title: 'Email',
      category_id: 'cat-1',
      is_archived: 0,
      is_deleted: 0,
      deleted_at: null,
      created_at: NOW,
      updated_at: NOW,
      fields: {
        username: 'user@example.com',
        password: 'v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBA==:CCCCCCCC',
      },
    };

    it('accepts valid portable Vault items and preserves ciphertext strings as-is', () => {
      expect(() =>
        validatePortableVaultItemsPayload([validItem], new Set(['cat-1'])),
      ).not.toThrow();
    });

    it('rejects missing/duplicate IDs, unknown category references, invalid flags, and bad fields', () => {
      expect(() => validatePortableVaultItemsPayload(null, null)).toThrow(ValidationError);
      expect(() => validatePortableVaultItemsPayload([[]], null)).toThrow(ValidationError);
      expect(() => validatePortableVaultItemsPayload([{ ...validItem, id: '' }], null)).toThrow(
        /missing an ID/i,
      );
      expect(() =>
        validatePortableVaultItemsPayload([validItem, validItem], new Set(['cat-1'])),
      ).toThrow(/duplicate Vault item IDs/i);
      expect(() => validatePortableVaultItemsPayload([validItem], new Set(['other-cat']))).toThrow(
        /missing category/i,
      );
      expect(() =>
        validatePortableVaultItemsPayload(
          [{ ...validItem, category_id: '   ' }],
          new Set(['cat-1']),
        ),
      ).toThrow(/invalid category_id/i);
      expect(() =>
        validatePortableVaultItemsPayload([{ ...validItem, is_archived: 2 }], new Set(['cat-1'])),
      ).toThrow(/is_archived/i);
      expect(() =>
        validatePortableVaultItemsPayload([{ ...validItem, is_deleted: true }], new Set(['cat-1'])),
      ).toThrow(/is_deleted/i);
      expect(() =>
        validatePortableVaultItemsPayload([{ ...validItem, deleted_at: 123 }], new Set(['cat-1'])),
      ).toThrow(/deleted_at/i);
      expect(() =>
        validatePortableVaultItemsPayload([{ ...validItem, fields: null }], new Set(['cat-1'])),
      ).toThrow(/missing fields/i);
      expect(() =>
        validatePortableVaultItemsPayload(
          [{ ...validItem, fields: { password: 12345 } }],
          new Set(['cat-1']),
        ),
      ).toThrow(/must have a string value/i);
    });
  });
});
