import { describe, expect, it } from '@jest/globals';

declare function require(moduleName: string): {
  existsSync(filePath: string): boolean;
  readFileSync(filePath: string, encoding: string): string;
  join(...paths: string[]): string;
};
declare const process: { cwd(): string };

const fs = require('node:fs');
const path = require('node:path');
const ROOT = process.cwd();

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

describe('Google Auth, Gmail Sync, and Drive Backup separation contracts', () => {
  it('keeps GoogleAuthProvider free of Gmail and Drive imports', () => {
    const source = readRepoFile('src/providers/GoogleAuthProvider.tsx');
    expect(source).not.toMatch(/from\s+['"][^'"]*gmail[^'"]*['"]/i);
    expect(source).not.toMatch(/from\s+['"][^'"]*drive[^'"]*['"]/i);
    expect(source).not.toMatch(/GoogleGmailContext|GoogleDriveBackupContext/);
  });

  it('keeps GmailSyncProvider free of Drive imports', () => {
    const source = readRepoFile('src/providers/GmailSyncProvider.tsx');
    expect(source).not.toMatch(/from\s+['"][^'"]*drive[^'"]*['"]/i);
    expect(source).not.toMatch(/GoogleDriveBackupContext|useGoogleDriveBackup/);
    expect(source).toMatch(/useGoogleAuth/);
    expect(source).toMatch(/AppState\.addEventListener/);
  });

  it('keeps GoogleDriveBackupProvider free of Gmail imports', () => {
    const source = readRepoFile('src/providers/GoogleDriveBackupProvider.tsx');
    expect(source).not.toMatch(/from\s+['"][^'"]*gmail[^'"]*['"]/i);
    expect(source).not.toMatch(/GoogleGmailContext|useGoogleGmail/);
    expect(source).toMatch(/useGoogleAuth/);
    expect(source).toMatch(/AppState\.addEventListener/);
  });

  it('keeps driveBackupScheduler free of Gmail imports and calls', () => {
    const source = readRepoFile('src/services/drive/driveBackupScheduler.ts');
    expect(source).not.toMatch(/from\s+['"][^'"]*gmail[^'"]*['"]/i);
    expect(source).not.toMatch(/cancelGmailSyncSchedule|getGmailSyncState|saveGmailSyncState/);
  });

  it('keeps feature contexts free of shared auth properties', () => {
    const gmailCtx = readRepoFile('src/providers/GoogleGmailContext.ts');
    const driveCtx = readRepoFile('src/providers/GoogleDriveBackupContext.ts');
    for (const ctx of [gmailCtx, driveCtx]) {
      expect(ctx).not.toMatch(/\bconnect\s*:/);
      expect(ctx).not.toMatch(/\bdisconnect\s*:/);
      expect(ctx).not.toMatch(/\bconnecting\s*:/);
      expect(ctx).not.toMatch(/\bconfigured\s*:/);
      expect(ctx).not.toMatch(/\bconfigurationError\s*:/);
    }
  });

  it('keeps GoogleAccountSettingsCard using useGoogleAuth independently of Drive busy state', () => {
    const card = readRepoFile('src/features/settings/screens/GoogleAccountSettingsCard.tsx');
    expect(card).toMatch(/useGoogleAuth/);
    expect(card).toMatch(/googleAuth\?\.connect\(\)/);
    expect(card).toMatch(/\.disconnect\(\)/);
    expect(card).not.toMatch(/driveBackup\.connect|driveBackup\.disconnect/);
    expect(card).not.toMatch(/driveBackup\.busy\s*\|\|\s*Boolean\(gmail\?\.syncing\)/);
  });

  it('keeps native Gmail plugin and generated Android copies in sync with no Result.retry or network constraint', () => {
    for (const filename of ['GmailSyncWorker.kt', 'KhisafeGmailSyncModule.kt']) {
      const pluginSource = readRepoFile(`plugins/android/native/gmail/${filename}`).replace(
        'package __PACKAGE__.gmail',
        'package com.khisafe.app.gmail',
      );
      const generatedPath = path.join(
        ROOT,
        `android/app/src/main/java/com/khisafe/app/gmail/${filename}`,
      );
      if (fs.existsSync(generatedPath)) {
        const androidSource = fs.readFileSync(generatedPath, 'utf8');
        expect(androidSource).toBe(pluginSource);
      }
    }

    const worker = readRepoFile('plugins/android/native/gmail/GmailSyncWorker.kt');
    expect(worker).toContain('khisafe_gmail_sync_unique');
    expect(worker).toContain('khisafe_gmail_sync_scheduled');
    expect(worker).not.toMatch(/return\s+Result\.retry\(\)/);
    expect(worker).not.toMatch(/setRequiredNetworkType/);
    expect(worker).not.toMatch(/AlarmManager|setExact|startForeground/);
  });

  it('exposes the expected native Gmail scheduling methods in KhisafeGmailSyncModule', () => {
    const mod = readRepoFile('plugins/android/native/gmail/KhisafeGmailSyncModule.kt');
    for (const method of [
      'fun enqueueSync(',
      'fun scheduleGmailSync(',
      'fun rescheduleGmailSync(',
      'fun cancelGmailSyncSchedule(',
      'fun getGmailScheduleStatus(',
      'fun getSyncWorkStatus(',
      'fun cancelSync(',
      'fun reportTaskResult(',
    ]) {
      expect(mod).toContain(method);
    }
  });
});
