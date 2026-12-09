import { describe, expect, it } from '@jest/globals';

declare const require: (id: string) => unknown;
declare const __dirname: string;

const path = require('node:path') as {
  resolve: (...parts: string[]) => string;
};

type AuditModule = {
  PRODUCTION_PACKAGE: string;
  PROHIBITED_PERMISSIONS: string[];
  REQUIRED_PERMISSIONS: string[];
  validateEnvironment: (appEnv: string | undefined) => string;
  resolveApkPath: (
    env: Record<string, string | undefined>,
    projectRoot: string,
    existsSync: (p: string) => boolean,
    statSync: (p: string) => { isFile: () => boolean },
  ) => string;
  detectInspectionTool: (options: {
    env: Record<string, string | undefined>;
    existsSync: (p: string) => boolean;
    execFile: (cmd: string, args: string[], opts: unknown) => string;
  }) => { tool: string; command: string };
  parseApkanalyzerPermissions: (output: string) => string[];
  parseApkanalyzerApplicationId: (output: string) => string | null;
  parseAaptPermissions: (output: string) => { packageName: string | null; permissions: string[] };
  parseAaptBadgingPackage: (output: string) => string | null;
  inspectApkWithTool: (
    apkPath: string,
    toolInfo: { tool: string; command: string },
    execFile: (cmd: string, args: string[], opts: unknown) => string,
  ) => { packageName: string; permissions: string[] };
  runProductionPermissionAudit: (options: Record<string, unknown>) => {
    status: string;
    passed: boolean;
  };
};

const {
  PRODUCTION_PACKAGE,
  PROHIBITED_PERMISSIONS,
  REQUIRED_PERMISSIONS,
  validateEnvironment,
  resolveApkPath,
  detectInspectionTool,
  parseApkanalyzerPermissions,
  parseApkanalyzerApplicationId,
  parseAaptPermissions,
  parseAaptBadgingPackage,
  inspectApkWithTool,
  runProductionPermissionAudit,
} = require('../scripts/productionPermissionsAudit') as AuditModule;

const MOCK_APK_PATH = path.resolve(
  __dirname,
  '..',
  'android',
  'app',
  'build',
  'outputs',
  'apk',
  'release',
  'app-release.apk',
);

const mockFileExists = (targetPath: string) => targetPath === MOCK_APK_PATH;
const mockStatFile = () => ({ isFile: () => true });

describe('Production APK Permission Security Verification', () => {
  it('1. passes when required network and app permissions are present', () => {
    const logs: string[] = [];
    const outcome = runProductionPermissionAudit({
      env: { APP_ENV: 'production' },
      existsSync: mockFileExists,
      statSync: mockStatFile,
      toolInfo: { tool: 'apkanalyzer', command: 'apkanalyzer' },
      inspectApk: () => ({
        packageName: PRODUCTION_PACKAGE,
        permissions: [...REQUIRED_PERMISSIONS, 'android.permission.USE_BIOMETRIC'],
      }),
      logger: (msg: string) => logs.push(msg),
    });

    expect(outcome.status).toBe('passed');
    expect(outcome.passed).toBe(true);
    expect(logs[0]).toContain('Environment: production');
    expect(logs[0]).toContain('Package: com.khisafe.app');
    expect(logs[0]).toContain('[PASS] INTERNET present');
    expect(logs[0]).toContain('[PASS] RECEIVE_SMS present');
    expect(logs[0]).toContain('[PASS] POST_NOTIFICATIONS present');
    expect(logs[0]).toContain('RESULT: ALL SECURITY CHECKS PASSED');
  });

  it('2. fails when android.permission.INTERNET is missing', () => {
    const logs: string[] = [];
    expect(() =>
      runProductionPermissionAudit({
        env: { APP_ENV: 'production' },
        existsSync: mockFileExists,
        statSync: mockStatFile,
        toolInfo: { tool: 'apkanalyzer', command: 'apkanalyzer' },
        inspectApk: () => ({
          packageName: PRODUCTION_PACKAGE,
          permissions: REQUIRED_PERMISSIONS.filter(
            (permission) => permission !== 'android.permission.INTERNET',
          ),
        }),
        logger: (msg: string) => logs.push(msg),
      }),
    ).toThrow(/android\.permission\.INTERNET/);
    expect(logs[0]).toContain('[FAIL] android.permission.INTERNET missing (required)');
    expect(logs[0]).toContain('RESULT: SECURITY CHECKS FAILED');
  });

  it('3. fails when android.permission.SYSTEM_ALERT_WINDOW is present', () => {
    const logs: string[] = [];
    expect(() =>
      runProductionPermissionAudit({
        env: { APP_ENV: 'production' },
        existsSync: mockFileExists,
        statSync: mockStatFile,
        toolInfo: { tool: 'apkanalyzer', command: 'apkanalyzer' },
        inspectApk: () => ({
          packageName: PRODUCTION_PACKAGE,
          permissions: [...REQUIRED_PERMISSIONS, 'android.permission.SYSTEM_ALERT_WINDOW'],
        }),
        logger: (msg: string) => logs.push(msg),
      }),
    ).toThrow(/android\.permission\.SYSTEM_ALERT_WINDOW/);
    expect(logs[0]).toContain('[FAIL] android.permission.SYSTEM_ALERT_WINDOW present (prohibited)');
  });

  it('4. fails when legacy prohibited permissions are present', () => {
    const legacy = [
      'android.permission.USE_FINGERPRINT',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ];
    for (const permission of legacy) {
      expect(() =>
        runProductionPermissionAudit({
          env: { APP_ENV: 'production' },
          existsSync: mockFileExists,
          statSync: mockStatFile,
          toolInfo: { tool: 'apkanalyzer', command: 'apkanalyzer' },
          inspectApk: () => ({
            packageName: PRODUCTION_PACKAGE,
            permissions: [...REQUIRED_PERMISSIONS, permission],
          }),
          logger: () => undefined,
        }),
      ).toThrow(new RegExp(permission.replace(/\./g, '\\.')));
    }
  });

  it('5. fails when android.permission.RECEIVE_SMS is missing', () => {
    const logs: string[] = [];
    expect(() =>
      runProductionPermissionAudit({
        env: { APP_ENV: 'production' },
        existsSync: mockFileExists,
        statSync: mockStatFile,
        toolInfo: { tool: 'apkanalyzer', command: 'apkanalyzer' },
        inspectApk: () => ({
          packageName: PRODUCTION_PACKAGE,
          permissions: ['android.permission.POST_NOTIFICATIONS'],
        }),
        logger: (msg: string) => logs.push(msg),
      }),
    ).toThrow(/android\.permission\.RECEIVE_SMS/);
    expect(logs[0]).toContain('[FAIL] android.permission.RECEIVE_SMS missing (required)');
  });

  it('6. fails when android.permission.POST_NOTIFICATIONS is missing', () => {
    const logs: string[] = [];
    expect(() =>
      runProductionPermissionAudit({
        env: { APP_ENV: 'production' },
        existsSync: mockFileExists,
        statSync: mockStatFile,
        toolInfo: { tool: 'apkanalyzer', command: 'apkanalyzer' },
        inspectApk: () => ({
          packageName: PRODUCTION_PACKAGE,
          permissions: ['android.permission.RECEIVE_SMS'],
        }),
        logger: (msg: string) => logs.push(msg),
      }),
    ).toThrow(/android\.permission\.POST_NOTIFICATIONS/);
    expect(logs[0]).toContain('[FAIL] android.permission.POST_NOTIFICATIONS missing (required)');
  });

  it('6b. fails when android.permission.RECEIVE_BOOT_COMPLETED is missing', () => {
    expect(() =>
      runProductionPermissionAudit({
        env: { APP_ENV: 'production' },
        existsSync: mockFileExists,
        statSync: mockStatFile,
        toolInfo: { tool: 'apkanalyzer', command: 'apkanalyzer' },
        inspectApk: () => ({
          packageName: PRODUCTION_PACKAGE,
          permissions: ['android.permission.RECEIVE_SMS', 'android.permission.POST_NOTIFICATIONS'],
        }),
        logger: () => undefined,
      }),
    ).toThrow(/android\.permission\.RECEIVE_BOOT_COMPLETED/);
  });

  it('7. fails when the APK package name does not match com.khisafe.app', () => {
    expect(() =>
      runProductionPermissionAudit({
        env: { APP_ENV: 'production' },
        existsSync: mockFileExists,
        statSync: mockStatFile,
        toolInfo: { tool: 'apkanalyzer', command: 'apkanalyzer' },
        inspectApk: () => ({
          packageName: 'com.khisafe.app.dev',
          permissions: [...REQUIRED_PERMISSIONS],
        }),
        logger: () => undefined,
      }),
    ).toThrow(/APK package mismatch: expected "com\.khisafe\.app", found "com\.khisafe\.app\.dev"/);
  });

  it('8. fails when the production APK is not found', () => {
    expect(() =>
      resolveApkPath(
        { APP_ENV: 'production' },
        path.resolve(__dirname, '..'),
        () => false,
        mockStatFile,
      ),
    ).toThrow(/Production release APK not found/);
  });

  it('9. fails when no Android SDK inspection tool is available', () => {
    expect(() =>
      detectInspectionTool({
        env: {},
        existsSync: () => false,
        execFile: () => {
          const err = new Error('not found') as Error & { code?: string };
          err.code = 'ENOENT';
          throw err;
        },
      }),
    ).toThrow(/Android SDK APK inspection tool unavailable/);
  });

  it('10. skips production verification in development environment and reports skip', () => {
    const logs: string[] = [];
    const outcome = runProductionPermissionAudit({
      env: { APP_ENV: 'development' },
      logger: (msg: string) => logs.push(msg),
    });

    expect(outcome.status).toBe('skipped');
    expect(outcome.passed).toBe(true);
    expect(logs[0]).toContain('SKIPPED');
    expect(logs[0]).toContain('APP_ENV=development');
  });

  it('11. skips production verification in staging environment and reports skip', () => {
    const logs: string[] = [];
    const outcome = runProductionPermissionAudit({
      env: { APP_ENV: 'staging' },
      logger: (msg: string) => logs.push(msg),
    });

    expect(outcome.status).toBe('skipped');
    expect(outcome.passed).toBe(true);
    expect(logs[0]).toContain('SKIPPED');
    expect(logs[0]).toContain('APP_ENV=staging');
  });

  it('12. fails safely when APP_ENV is missing or invalid', () => {
    expect(() => validateEnvironment(undefined)).toThrow(/APP_ENV is required/);
    expect(() => validateEnvironment('')).toThrow(/APP_ENV is required/);
    expect(() => validateEnvironment('qa')).toThrow(/Invalid APP_ENV "qa"/);
  });

  it('parses apkanalyzer and aapt outputs reliably without substring false positives', () => {
    const apkanalyzerPerms = parseApkanalyzerPermissions(
      'android.permission.RECEIVE_SMS\nandroid.permission.POST_NOTIFICATIONS\n',
    );
    expect(apkanalyzerPerms).toEqual([
      'android.permission.RECEIVE_SMS',
      'android.permission.POST_NOTIFICATIONS',
    ]);
    expect(parseApkanalyzerApplicationId('com.khisafe.app\n')).toBe('com.khisafe.app');

    const aaptParsed = parseAaptPermissions(
      [
        'package: com.khisafe.app',
        "uses-permission: name='android.permission.RECEIVE_SMS'",
        "uses-permission: name='android.permission.POST_NOTIFICATIONS'",
      ].join('\n'),
    );
    expect(aaptParsed.packageName).toBe('com.khisafe.app');
    expect(aaptParsed.permissions).toEqual([
      'android.permission.RECEIVE_SMS',
      'android.permission.POST_NOTIFICATIONS',
    ]);
    expect(
      parseAaptBadgingPackage(
        "package: name='com.khisafe.app' versionCode='1' versionName='1.0.0'",
      ),
    ).toBe('com.khisafe.app');

    const mockedInspect = inspectApkWithTool(
      MOCK_APK_PATH,
      { tool: 'apkanalyzer', command: 'apkanalyzer' },
      ((_cmd: string, args: string[]) => {
        if (args[1] === 'permissions') {
          return 'android.permission.RECEIVE_SMS\nandroid.permission.POST_NOTIFICATIONS\n';
        }
        return 'com.khisafe.app\n';
      }) as never,
    );
    expect(mockedInspect).toEqual({
      packageName: 'com.khisafe.app',
      permissions: ['android.permission.RECEIVE_SMS', 'android.permission.POST_NOTIFICATIONS'],
    });
    expect(PROHIBITED_PERMISSIONS).toHaveLength(4);
    expect(REQUIRED_PERMISSIONS).toHaveLength(6);
  });
});
