const fs = require("node:fs");
const path = require("node:path");

const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
} = require("@expo/config-plugins");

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

const RELEASE_GRADLE_MARKER = "// PAISA_RELEASE_SIGNING_CONFIG";

function withPaisaSecurity(config) {
  const appEnv = config.extra?.appEnv ?? "development";
  const isProduction = appEnv === "production";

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
      throw new Error("Paisa Security: Android application node not found");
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
  // 2. Preserve Release Signing Configuration
  // --------------------------------------------------

  config = withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;

    // Remove the existing Paisa signing block before
    // inserting the updated version.
    // This prevents duplicate blocks across prebuilds.
    const existingMarkerIndex = contents.indexOf(RELEASE_GRADLE_MARKER);

    if (existingMarkerIndex !== -1) {
      contents = contents.slice(0, existingMarkerIndex).trimEnd();
    }

    const releaseSigningConfig = `

// PAISA_RELEASE_SIGNING_CONFIG
// Persist release signing configuration across Expo prebuilds.

android {
    def paisaReleaseStoreFile =
        System.getenv("PAISA_RELEASE_STORE_FILE") ?:
        project.findProperty("PAISA_RELEASE_STORE_FILE")

    def paisaReleaseStorePassword =
        System.getenv("PAISA_RELEASE_STORE_PASSWORD") ?:
        project.findProperty("PAISA_RELEASE_STORE_PASSWORD")

    def paisaReleaseKeyAlias =
        System.getenv("PAISA_RELEASE_KEY_ALIAS") ?:
        project.findProperty("PAISA_RELEASE_KEY_ALIAS")

    def paisaReleaseKeyPassword =
        System.getenv("PAISA_RELEASE_KEY_PASSWORD") ?:
        project.findProperty("PAISA_RELEASE_KEY_PASSWORD")

    def paisaSigningValues = [
        paisaReleaseStoreFile,
        paisaReleaseStorePassword,
        paisaReleaseKeyAlias,
        paisaReleaseKeyPassword
    ]

    if (!paisaSigningValues.every { it }) {
        throw new GradleException(
            "Paisa release signing is required. Configure all four PAISA_RELEASE_* values."
        )
    }

    def paisaKeystoreFile = file(paisaReleaseStoreFile)

    if (!paisaKeystoreFile.exists() || !paisaKeystoreFile.isFile()) {
        throw new GradleException(
            "Paisa release keystore file does not exist: " + paisaKeystoreFile
        )
    }

    def paisaReleaseSigning =
        signingConfigs.maybeCreate("release")

    paisaReleaseSigning.storeFile = paisaKeystoreFile
    paisaReleaseSigning.storeType = "pkcs12"
    paisaReleaseSigning.storePassword = paisaReleaseStorePassword
    paisaReleaseSigning.keyAlias = paisaReleaseKeyAlias
    paisaReleaseSigning.keyPassword = paisaReleaseKeyPassword

    buildTypes.getByName("release").signingConfig =
        paisaReleaseSigning
}
`;

    contents += releaseSigningConfig;

    modConfig.modResults.contents = contents;

    return modConfig;
  });

  // --------------------------------------------------
  // 3. Copy Secure Backup XML Files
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
            `Paisa Security: Missing backup configuration file: ${source}`,
          );
        }

        fs.copyFileSync(source, destination);
      }

      return modConfig;
    },
  ]);

  return config;
}

module.exports = withPaisaSecurity;
