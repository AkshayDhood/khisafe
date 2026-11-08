const fs = require("node:fs");
const path = require("node:path");

const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
} = require("@expo/config-plugins");

const BLOCKED_PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.SYSTEM_ALERT_WINDOW",
  "android.permission.USE_FINGERPRINT",
  "android.permission.READ_EXTERNAL_STORAGE",
  "android.permission.WRITE_EXTERNAL_STORAGE",
];

const BACKUP_FILES = [
  "secure_store_backup_rules.xml",
  "secure_store_data_extraction_rules.xml",
];

const RELEASE_GRADLE_MARKER = "// PAISA_RELEASE_SIGNING_CONFIG";

function withPaisaSecurity(config) {
  // --------------------------------------------------
  // 1. Android Manifest Security
  // --------------------------------------------------

  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";

    manifest["uses-permission"] ??= [];

    // Block unwanted permissions in the main manifest.
    // Development debug permissions are managed separately
    // by withExpenseWidget.
    for (const permission of BLOCKED_PERMISSIONS) {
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

    if (paisaSigningValues.every { it }) {
        def paisaReleaseSigning =
            signingConfigs.maybeCreate("release")

        paisaReleaseSigning.storeFile =
            file(paisaReleaseStoreFile)

        paisaReleaseSigning.storePassword =
            paisaReleaseStorePassword

        paisaReleaseSigning.keyAlias =
            paisaReleaseKeyAlias

        paisaReleaseSigning.keyPassword =
            paisaReleaseKeyPassword

        buildTypes.getByName("release").signingConfig =
            paisaReleaseSigning

    } else if (paisaSigningValues.any { it }) {
        throw new GradleException(
            "Paisa release signing is incomplete. Configure all four PAISA_RELEASE_* values."
        )
    }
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
