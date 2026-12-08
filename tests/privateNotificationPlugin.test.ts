import { describe, expect, it, jest } from '@jest/globals';

declare const require: (id: string) => unknown;
declare const __dirname: string;

const fs = require('node:fs') as {
  mkdtempSync: (prefix: string) => string;
  mkdirSync: (path: string, options: { recursive: boolean }) => void;
  writeFileSync: (path: string, value: string) => void;
  readFileSync: (path: string, encoding: string) => string;
  rmSync: (path: string, options: { recursive: boolean; force: boolean }) => void;
};
const os = require('node:os') as { tmpdir: () => string };
const path = require('node:path') as {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
};

jest.mock('@expo/config-plugins', () => ({
  withAndroidManifest: (config: object) => config,
  withAppBuildGradle: (config: object) => config,
  withDangerousMod: (config: object, mod: [string, unknown]) => ({ ...config, runMod: mod[1] }),
}));

type NativePlugin = (config: object) => {
  runMod: (config: { modRequest: { platformProjectRoot: string } }) => Promise<unknown>;
};
const plugin = require(
  path.resolve(__dirname, '..', 'plugins', 'android', 'withKhisafeNative.js'),
) as NativePlugin;

describe('private notification startup registration', () => {
  it('installs the migration before React Native startup and remains idempotent', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khisafe-notification-plugin-'));
    try {
      const android = path.join(root, 'android');
      const packageRoot = path.join(android, 'app', 'src', 'main', 'java', 'com', 'khisafe', 'app');
      fs.mkdirSync(packageRoot, { recursive: true });
      const application = path.join(packageRoot, 'MainApplication.kt');
      fs.writeFileSync(
        application,
        [
          'package com.khisafe.app',
          'import expo.modules.ExpoReactHostFactory',
          'class MainApplication {',
          '  override fun onCreate() {',
          '    super.onCreate()',
          '    loadReactNative(this)',
          '  }',
          '  val packages = PackageList(this).packages.apply {',
          '  }',
          '}',
          '',
        ].join('\n'),
      );
      fs.writeFileSync(
        path.join(android, 'app', 'build.gradle'),
        'android {\n}\ndependencies {\n    implementation("com.facebook.react:react-android")\n}\n',
      );
      const config = plugin({ android: { package: 'com.khisafe.app' } });
      const input = { modRequest: { platformProjectRoot: android } };
      await config.runMod(input);
      await config.runMod(input);
      const result = fs.readFileSync(application, 'utf8');
      expect(result.match(/PrivateNotificationMigration\.migrate\(this\)/g)).toHaveLength(1);
      expect(result.indexOf('PrivateNotificationMigration.migrate(this)')).toBeLessThan(
        result.indexOf('loadReactNative(this)'),
      );
      const source = fs.readFileSync(
        path.join(packageRoot, 'notification', 'PrivateNotificationMigration.kt'),
        'utf8',
      );
      expect(source).toContain('package com.khisafe.app.notification');
      expect(fs.readFileSync(path.join(android, 'app', 'build.gradle'), 'utf8')).toContain(
        'org.robolectric:robolectric:4.16.1',
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
