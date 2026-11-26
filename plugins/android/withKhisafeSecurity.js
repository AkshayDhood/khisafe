const fs = require("node:fs");
const path = require("node:path");

const {
  withAndroidManifest,
  withDangerousMod,
  withFinalizedMod,
  withMainActivity,
} = require("@expo/config-plugins");

const FLAG_SECURE_START = "// KHISAFE_FLAG_SECURE_START";
const FLAG_SECURE_END = "// KHISAFE_FLAG_SECURE_END";
const WINDOW_MANAGER_IMPORT = "import android.view.WindowManager";

function isScreenCaptureProtectedEnv(appEnv) {
  return appEnv === "staging" || appEnv === "production";
}

function applyFlagSecureToActivity(contents, enableFlagSecure, activityName = "Activity") {
  const newline = contents.includes("\r\n") ? "\r\n" : "\n";

  // Remove any previously injected FLAG_SECURE block so repeated runs and env switches stay clean.
  let updated = contents.replace(
    /^[ \t]*\/\/ KHISAFE_FLAG_SECURE_START[\s\S]*?\/\/ KHISAFE_FLAG_SECURE_END[ \t]*\r?\n?/gm,
    "",
  );

  // Strip the WindowManager import only when no other WindowManager usage remains.
  const withoutWindowManagerImport = updated.replace(
    /^import android\.view\.WindowManager[ \t]*\r?\n/gm,
    "",
  );
  if (!withoutWindowManagerImport.includes("WindowManager")) {
    updated = withoutWindowManagerImport;
  }

  if (!enableFlagSecure) {
    return updated;
  }

  if (!updated.includes(WINDOW_MANAGER_IMPORT)) {
    const bundleImportPattern = /^(import android\.os\.Bundle[ \t]*\r?\n)/m;
    const packagePattern = /^(package [^\r\n]+\r?\n)/m;
    if (bundleImportPattern.test(updated)) {
      updated = updated.replace(
        bundleImportPattern,
        `$1${WINDOW_MANAGER_IMPORT}${newline}`,
      );
    } else if (packagePattern.test(updated)) {
      updated = updated.replace(
        packagePattern,
        `$1${newline}${WINDOW_MANAGER_IMPORT}${newline}`,
      );
    } else {
      throw new Error(
        `Khisafe Security: could not locate import insertion point in ${activityName}`,
      );
    }
  }

  const onCreatePattern = /^([ \t]*override fun onCreate\([^)]*\)\s*\{\r?\n)/m;
  if (!onCreatePattern.test(updated)) {
    throw new Error(
      `Khisafe Security: could not locate onCreate() in ${activityName}`,
    );
  }

  updated = updated.replace(onCreatePattern, (_, header) => {
    const methodIndentMatch = header.match(/^([ \t]*)/);
    const bodyIndent = `${methodIndentMatch ? methodIndentMatch[1] : ""}  `;
    return (
      `${header}` +
      `${bodyIndent}${FLAG_SECURE_START}${newline}` +
      `${bodyIndent}window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)${newline}` +
      `${bodyIndent}${FLAG_SECURE_END}${newline}`
    );
  });

  return updated;
}

const PRODUCTION_BLOCKED_PERMISSIONS = [
  // Network and remote push permissions
  "android.permission.INTERNET",
  "android.permission.ACCESS_NETWORK_STATE",
  "android.permission.WAKE_LOCK",
  "com.google.android.c2dm.permission.RECEIVE",

  // Overlay and legacy biometric permissions
  "android.permission.SYSTEM_ALERT_WINDOW",
  "android.permission.USE_FINGERPRINT",

  // Legacy storage permissions
  "android.permission.READ_EXTERNAL_STORAGE",
  "android.permission.WRITE_EXTERNAL_STORAGE",

  // Google Play install referrer
  "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",

  // Launcher badge permissions
  "com.sec.android.provider.badge.permission.READ",
  "com.sec.android.provider.badge.permission.WRITE",
  "com.htc.launcher.permission.READ_SETTINGS",
  "com.htc.launcher.permission.UPDATE_SHORTCUT",
  "com.sonyericsson.home.permission.BROADCAST_BADGE",
  "com.sonymobile.home.permission.PROVIDER_INSERT_BADGE",
  "com.anddoes.launcher.permission.UPDATE_COUNT",
  "com.majeur.launcher.permission.UPDATE_BADGE",
  "com.huawei.android.launcher.permission.CHANGE_BADGE",
  "com.huawei.android.launcher.permission.READ_SETTINGS",
  "com.huawei.android.launcher.permission.WRITE_SETTINGS",
  "android.permission.READ_APP_BADGE",
  "com.oppo.launcher.permission.READ_SETTINGS",
  "com.oppo.launcher.permission.WRITE_SETTINGS",
  "me.everything.badger.permission.BADGE_COUNT_READ",
  "me.everything.badger.permission.BADGE_COUNT_WRITE",
];

const BACKUP_FILES = [
  "secure_store_backup_rules.xml",
  "secure_store_data_extraction_rules.xml",
];

function withKhisafeSecurity(config) {
  const packageName = config.android && config.android.package;
  if (!packageName) {
    throw new Error("Set expo.android.package before enabling Khisafe security.");
  }

  const appEnv = config.extra?.appEnv ?? "development";
  const isProduction = appEnv === "production";
  const isScreenCaptureProtected = isScreenCaptureProtectedEnv(appEnv);

  // --------------------------------------------------
  // 1. Android Manifest Security
  // --------------------------------------------------

  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";

    manifest["uses-permission"] ??= [];

    // Block unwanted permissions only in production.
    // Development and staging permissions remain untouched.
    if (isProduction) {
      for (const permission of PRODUCTION_BLOCKED_PERMISSIONS) {
        const existing = manifest["uses-permission"].find(
          (item) => item.$["android:name"] === permission,
        );

        if (existing) {
          existing.$["tools:node"] = "remove";
        } else {
          manifest["uses-permission"].push({
            $: {
              "android:name": permission,
              "tools:node": "remove",
            },
          });
        }
      }
    }

    // Application security configuration.
    const application = manifest.application?.[0];

    if (!application) {
      throw new Error("Khisafe Security: Android application node not found");
    }

    application.$ = {
      ...application.$,
      "android:allowBackup": "false",
      "android:usesCleartextTraffic": "false",
      "android:fullBackupContent": "@xml/secure_store_backup_rules",
      "android:dataExtractionRules": "@xml/secure_store_data_extraction_rules",
    };

    return modConfig;
  });

  // --------------------------------------------------
  // 2. Copy Secure Backup XML Files
  // --------------------------------------------------

  config = withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const sourceDir = path.join(__dirname, "security");

      const destinationDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
        "xml",
      );

      fs.mkdirSync(destinationDir, {
        recursive: true,
      });

      for (const filename of BACKUP_FILES) {
        const source = path.join(sourceDir, filename);

        const destination = path.join(destinationDir, filename);

        if (!fs.existsSync(source)) {
          throw new Error(
            `Khisafe Security: Missing backup configuration file: ${source}`,
          );
        }

        fs.copyFileSync(source, destination);
      }

      return modConfig;
    },
  ]);

  // --------------------------------------------------
  // 3. Apply/Remove FLAG_SECURE on MainActivity
  // --------------------------------------------------

  config = withMainActivity(config, (modConfig) => {
    modConfig.modResults.contents = applyFlagSecureToActivity(
      modConfig.modResults.contents,
      isScreenCaptureProtected,
      "MainActivity.kt",
    );
    return modConfig;
  });

  // --------------------------------------------------
  // 4. Apply/Remove FLAG_SECURE on ExpenseQuickAddActivity
  //    Runs in finalized mod so widget files copied by withKhisafeWidgets are updated last.
  // --------------------------------------------------

  config = withFinalizedMod(config, [
    "android",
    async (modConfig) => {
      const packagePath = packageName.split(".").join(path.sep);
      const quickAddActivityPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "java",
        packagePath,
        "widget",
        "activities",
        "ExpenseQuickAddActivity.kt",
      );

      if (fs.existsSync(quickAddActivityPath)) {
        const contents = fs.readFileSync(quickAddActivityPath, "utf8");
        const updated = applyFlagSecureToActivity(
          contents,
          isScreenCaptureProtected,
          "ExpenseQuickAddActivity.kt",
        );
        if (updated !== contents) {
          fs.writeFileSync(quickAddActivityPath, updated, "utf8");
        }
      }

      return modConfig;
    },
  ]);

  return config;
}

withKhisafeSecurity.applyFlagSecureToActivity = applyFlagSecureToActivity;
withKhisafeSecurity.isScreenCaptureProtectedEnv = isScreenCaptureProtectedEnv;
module.exports = withKhisafeSecurity;
