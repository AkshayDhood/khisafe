import { afterEach, describe, expect, it } from '@jest/globals';

declare const require: (id: string) => unknown;
declare const __dirname: string;

const fs = require('node:fs') as {
  existsSync: (targetPath: string) => boolean;
  mkdirSync: (targetPath: string, options?: { recursive?: boolean }) => void;
  mkdtempSync: (prefix: string) => string;
  readFileSync: (targetPath: string, encoding: string) => string;
  rmSync: (targetPath: string, options?: { recursive?: boolean; force?: boolean }) => void;
  writeFileSync: (targetPath: string, data: string, encoding: string) => void;
};
const os = require('node:os') as {
  tmpdir: () => string;
};
const path = require('node:path') as {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
  sep: string;
};

type AndroidConfigHelpers = {
  compileModsAsync: (
    config: Record<string, unknown>,
    options: { projectRoot: string; platforms: string[]; introspect?: boolean },
  ) => Promise<Record<string, unknown>>;
};

type SecurityPlugin = ((config: Record<string, unknown>) => Record<string, unknown>) & {
  applyFlagSecureToActivity: (
    contents: string,
    enableFlagSecure: boolean,
    activityName?: string,
  ) => string;
  isScreenCaptureProtectedEnv: (appEnv: string) => boolean;
};

type WidgetsPlugin = (config: Record<string, unknown>) => Record<string, unknown>;

const ROOT_DIR = path.resolve(__dirname, '..');
const { compileModsAsync } = require('@expo/config-plugins') as AndroidConfigHelpers;
const withKhisafeSecurity = require(
  path.join(ROOT_DIR, 'plugins', 'android', 'withKhisafeSecurity.js'),
) as SecurityPlugin;
const withKhisafeWidgets = require(
  path.join(ROOT_DIR, 'plugins', 'android', 'withKhisafeWidgets.js'),
) as WidgetsPlugin;

function createTempAndroidProject(packageName: string): {
  projectRoot: string;
  mainActivityPath: string;
  quickAddActivityPath: string;
  mainApplicationPath: string;
  widgetProviderPath: string;
  addWidgetProviderPath: string;
  manifestPath: string;
} {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'khisafe-flag-secure-'));
  const androidRoot = path.join(projectRoot, 'android');
  const mainRoot = path.join(androidRoot, 'app', 'src', 'main');
  const packagePath = packageName.split('.').join(path.sep);
  const javaPackageRoot = path.join(mainRoot, 'java', packagePath);

  fs.mkdirSync(javaPackageRoot, { recursive: true });
  fs.mkdirSync(path.join(mainRoot, 'res', 'xml'), { recursive: true });

  const manifestPath = path.join(mainRoot, 'AndroidManifest.xml');
  fs.writeFileSync(
    manifestPath,
    [
      `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${packageName}">`,
      '  <application android:name=".MainApplication" android:label="Khisafe">',
      '    <activity android:name=".MainActivity" android:exported="true">',
      '      <intent-filter>',
      '        <action android:name="android.intent.action.MAIN" />',
      '        <category android:name="android.intent.category.LAUNCHER" />',
      '      </intent-filter>',
      '    </activity>',
      '  </application>',
      '</manifest>',
      '',
    ].join('\n'),
    'utf8',
  );

  const mainActivityPath = path.join(javaPackageRoot, 'MainActivity.kt');
  fs.writeFileSync(
    mainActivityPath,
    [
      `package ${packageName}`,
      'import expo.modules.splashscreen.SplashScreenManager',
      '',
      'import android.os.Build',
      'import android.os.Bundle',
      'import com.facebook.react.ReactActivity',
      '',
      'class MainActivity : ReactActivity() {',
      '  override fun onCreate(savedInstanceState: Bundle?) {',
      '    SplashScreenManager.registerOnActivity(this)',
      '    super.onCreate(null)',
      '  }',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );

  const mainApplicationPath = path.join(javaPackageRoot, 'MainApplication.kt');
  fs.writeFileSync(
    mainApplicationPath,
    [
      `package ${packageName}`,
      'import expo.modules.ExpoReactHostFactory',
      '',
      'class MainApplication {',
      '  val packages =',
      '    PackageList(this).packages.apply {',
      '    }',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );

  const quickAddActivityPath = path.join(
    javaPackageRoot,
    'widget',
    'activities',
    'ExpenseQuickAddActivity.kt',
  );
  const widgetProviderPath = path.join(
    javaPackageRoot,
    'widget',
    'providers',
    'ExpenseWidgetProvider.kt',
  );
  const addWidgetProviderPath = path.join(
    javaPackageRoot,
    'widget',
    'providers',
    'KhisafeAddWidgetProvider.kt',
  );

  return {
    projectRoot,
    mainActivityPath,
    quickAddActivityPath,
    mainApplicationPath,
    widgetProviderPath,
    addWidgetProviderPath,
    manifestPath,
  };
}

async function runSecurityAndWidgetPlugins(params: {
  projectRoot: string;
  appEnv: 'development' | 'staging' | 'production';
  packageName: string;
  scheme: string;
}): Promise<void> {
  let config: Record<string, unknown> = {
    name: 'Khisafe',
    slug: 'khisafe',
    scheme: params.scheme,
    android: { package: params.packageName },
    extra: { appEnv: params.appEnv },
  };
  config = withKhisafeWidgets(config);
  config = withKhisafeSecurity(config);
  await compileModsAsync(config, {
    projectRoot: params.projectRoot,
    platforms: ['android'],
  });
}

describe('H3 FLAG_SECURE protection (withKhisafeSecurity)', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('enables FLAG_SECURE policy strictly for staging and production environments', () => {
    expect(withKhisafeSecurity.isScreenCaptureProtectedEnv('development')).toBe(false);
    expect(withKhisafeSecurity.isScreenCaptureProtectedEnv('staging')).toBe(true);
    expect(withKhisafeSecurity.isScreenCaptureProtectedEnv('production')).toBe(true);
  });

  it('disables FLAG_SECURE in development builds on both MainActivity and ExpenseQuickAddActivity', async () => {
    const project = createTempAndroidProject('com.khisafe.app.dev');
    tempRoots.push(project.projectRoot);

    await runSecurityAndWidgetPlugins({
      projectRoot: project.projectRoot,
      appEnv: 'development',
      packageName: 'com.khisafe.app.dev',
      scheme: 'khisafe-dev',
    });

    const mainActivity = fs.readFileSync(project.mainActivityPath, 'utf8');
    const quickAdd = fs.readFileSync(project.quickAddActivityPath, 'utf8');
    const widgetProvider = fs.readFileSync(project.widgetProviderPath, 'utf8');
    const addWidgetProvider = fs.readFileSync(project.addWidgetProviderPath, 'utf8');

    expect(mainActivity).not.toContain('FLAG_SECURE');
    expect(mainActivity).not.toContain('WindowManager');
    expect(quickAdd).not.toContain('FLAG_SECURE');
    expect(quickAdd).not.toContain('WindowManager');
    expect(widgetProvider).not.toContain('FLAG_SECURE');
    expect(addWidgetProvider).not.toContain('FLAG_SECURE');
  });

  it.each([
    {
      appEnv: 'staging' as const,
      packageName: 'com.khisafe.app.staging',
      scheme: 'khisafe-staging',
    },
    { appEnv: 'production' as const, packageName: 'com.khisafe.app', scheme: 'khisafe' },
  ])(
    'applies FLAG_SECURE early in onCreate for both Activities in $appEnv builds without affecting widgets',
    async ({ appEnv, packageName, scheme }) => {
      const project = createTempAndroidProject(packageName);
      tempRoots.push(project.projectRoot);

      await runSecurityAndWidgetPlugins({
        projectRoot: project.projectRoot,
        appEnv,
        packageName,
        scheme,
      });

      const mainActivity = fs.readFileSync(project.mainActivityPath, 'utf8');
      const quickAdd = fs.readFileSync(project.quickAddActivityPath, 'utf8');
      const widgetProvider = fs.readFileSync(project.widgetProviderPath, 'utf8');
      const addWidgetProvider = fs.readFileSync(project.addWidgetProviderPath, 'utf8');

      for (const activitySource of [mainActivity, quickAdd]) {
        expect(activitySource).toContain('import android.view.WindowManager');
        expect(activitySource).toContain(
          'window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)',
        );
        const flagIdx = activitySource.indexOf('FLAG_SECURE');
        const superOnCreateIdx = activitySource.indexOf('super.onCreate(');
        expect(flagIdx).toBeGreaterThan(-1);
        expect(superOnCreateIdx).toBeGreaterThan(flagIdx);
      }

      // MainActivity also places FLAG_SECURE before SplashScreenManager registration
      expect(mainActivity.indexOf('FLAG_SECURE')).toBeLessThan(
        mainActivity.indexOf('SplashScreenManager.registerOnActivity'),
      );
      // QuickAddActivity also places FLAG_SECURE before biometricLockEnabled() / UI initialization
      expect(quickAdd.indexOf('FLAG_SECURE')).toBeLessThan(
        quickAdd.indexOf('biometricLockEnabled()'),
      );

      // Home-screen widgets must remain untouched and free of FLAG_SECURE
      expect(widgetProvider).not.toContain('FLAG_SECURE');
      expect(addWidgetProvider).not.toContain('FLAG_SECURE');
    },
  );

  it('is idempotent across repeated plugin runs and removes stale FLAG_SECURE when switching to development', async () => {
    const project = createTempAndroidProject('com.khisafe.app');
    tempRoots.push(project.projectRoot);

    // Run production twice in a row (simulating repeated expo prebuild without --clean)
    await runSecurityAndWidgetPlugins({
      projectRoot: project.projectRoot,
      appEnv: 'production',
      packageName: 'com.khisafe.app',
      scheme: 'khisafe',
    });
    const firstMain = fs.readFileSync(project.mainActivityPath, 'utf8');
    const firstQuickAdd = fs.readFileSync(project.quickAddActivityPath, 'utf8');

    await runSecurityAndWidgetPlugins({
      projectRoot: project.projectRoot,
      appEnv: 'production',
      packageName: 'com.khisafe.app',
      scheme: 'khisafe',
    });
    const secondMain = fs.readFileSync(project.mainActivityPath, 'utf8');
    const secondQuickAdd = fs.readFileSync(project.quickAddActivityPath, 'utf8');

    expect(secondMain).toBe(firstMain);
    expect(secondQuickAdd).toBe(firstQuickAdd);
    expect(secondMain.match(/import android\.view\.WindowManager/g)).toHaveLength(1);
    expect(secondMain.match(/WindowManager\.LayoutParams\.FLAG_SECURE/g)).toHaveLength(2);
    expect(secondQuickAdd.match(/import android\.view\.WindowManager/g)).toHaveLength(1);
    expect(secondQuickAdd.match(/WindowManager\.LayoutParams\.FLAG_SECURE/g)).toHaveLength(2);

    // Switch back to development on the same files without wiping android/
    await runSecurityAndWidgetPlugins({
      projectRoot: project.projectRoot,
      appEnv: 'development',
      packageName: 'com.khisafe.app',
      scheme: 'khisafe',
    });

    const devMain = fs.readFileSync(project.mainActivityPath, 'utf8');
    const devQuickAdd = fs.readFileSync(project.quickAddActivityPath, 'utf8');

    expect(devMain).not.toContain('FLAG_SECURE');
    expect(devMain).not.toContain('WindowManager');
    expect(devMain).not.toContain('KHISAFE_FLAG_SECURE');
    expect(devQuickAdd).not.toContain('FLAG_SECURE');
    expect(devQuickAdd).not.toContain('WindowManager');
    expect(devQuickAdd).not.toContain('KHISAFE_FLAG_SECURE');
  });

  it('preserves unrelated WindowManager imports while removing only FLAG_SECURE blocks', () => {
    const sampleWithCustomWindowManager = [
      'package com.khisafe.app.dev',
      'import android.os.Bundle',
      'import android.view.WindowManager',
      '',
      'class CustomActivity {',
      '  override fun onCreate(savedInstanceState: Bundle?) {',
      '    // KHISAFE_FLAG_SECURE_START',
      '    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)',
      '    // KHISAFE_FLAG_SECURE_END',
      '    val type = WindowManager.LayoutParams.TYPE_APPLICATION',
      '    super.onCreate(savedInstanceState)',
      '  }',
      '}',
      '',
    ].join('\n');

    const cleaned = withKhisafeSecurity.applyFlagSecureToActivity(
      sampleWithCustomWindowManager,
      false,
      'CustomActivity.kt',
    );
    expect(cleaned).not.toContain('FLAG_SECURE');
    expect(cleaned).toContain('import android.view.WindowManager');
    expect(cleaned).toContain('WindowManager.LayoutParams.TYPE_APPLICATION');
  });
});
