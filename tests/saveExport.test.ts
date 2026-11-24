import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { NativeModules, Platform } from 'react-native';
import { saveExport } from '../src/services/export/saveExport';

jest.mock('expo-file-system', () => ({ File: jest.fn(), Paths: { cache: {} } }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));

describe('Android document export', () => {
  const native = NativeModules as typeof NativeModules & {
    KhisafeExportModule?: {
      saveDocument: (name: string, mime: string, content: string) => Promise<boolean>;
    };
  };
  const originalPlatform = Platform.OS;

  afterEach(() => {
    Platform.OS = originalPlatform;
    delete native.KhisafeExportModule;
  });

  it('passes the name, MIME type and exact content to the picker', async () => {
    Platform.OS = 'android';
    const saveDocument = jest
      .fn<(name: string, mime: string, content: string) => Promise<boolean>>()
      .mockResolvedValue(true);
    native.KhisafeExportModule = { saveDocument };
    await expect(saveExport('ledger.csv', '₹1\r\n', 'text/csv')).resolves.toBe(true);
    expect(saveDocument).toHaveBeenCalledWith('ledger.csv', 'text/csv', '₹1\r\n');
  });

  it('propagates cancellation and picker errors without reporting success', async () => {
    Platform.OS = 'android';
    const saveDocument = jest
      .fn<(name: string, mime: string, content: string) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('Permission denied'));
    native.KhisafeExportModule = { saveDocument };
    await expect(saveExport('backup.json', '{}', 'application/json')).resolves.toBe(false);
    await expect(saveExport('backup.json', '{}', 'application/json')).rejects.toThrow(
      'Permission denied',
    );
  });
});
