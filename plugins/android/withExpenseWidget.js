const fs = require("node:fs");
const path = require("node:path");

const {
  withAndroidManifest,
  withDangerousMod,
} = require("@expo/config-plugins");

const COMPONENTS = {
  receiver: "widget.providers.ExpenseWidgetProvider",
  addReceiver: "widget.providers.PaisaAddWidgetProvider",
  activity: "widget.activities.ExpenseQuickAddActivity",
};

function updateComponentName(entries, targetName, previousSuffix) {
  const component = entries.find((entry) => {
    const name = entry.$["android:name"];
    return name === targetName || name?.endsWith(previousSuffix);
  });
  if (!component) return false;
  component.$["android:name"] = targetName;
  return true;
}

const DEBUG_ONLY_PERMISSIONS = [
  "android.permission.INTERNET",
  "android.permission.SYSTEM_ALERT_WINDOW",
];

function withExpenseWidget(config) {
  const packageName = config.android && config.android.package;

  if (!packageName) {
    throw new Error(
      "Set expo.android.package before enabling the Paisa widget.",
    );
  }

  // Read the environment selected in app.config.js.
  // Only development receives debug-only permissions.
  const appEnv = config.extra?.appEnv;
  const isDevelopment = appEnv === "development";

  const WIDGET_URL_SCHEME = config.scheme || "paisa";
  const URL_SCHEME_METADATA = `${packageName}.url_scheme`;
  const currentSchemaVersion = readCurrentSchemaVersion();

  // --------------------------------------------------
  // 1. Android Manifest Configuration
  // --------------------------------------------------

  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    const application = manifest.application?.[0];

    if (!application) {
      throw new Error(
        "Could not find the Android application manifest entry for the expense widget.",
      );
    }

    application["meta-data"] ??= [];
    const urlSchemeMetadata = application["meta-data"].find(
      (entry) => entry.$["android:name"] === URL_SCHEME_METADATA,
    );
    if (urlSchemeMetadata) {
      urlSchemeMetadata.$["android:value"] = WIDGET_URL_SCHEME;
    } else {
      application["meta-data"].push({
        $: {
          "android:name": URL_SCHEME_METADATA,
          "android:value": WIDGET_URL_SCHEME,
        },
      });
    }

    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";

    manifest["uses-permission"] ??= [];

    application.$["android:allowBackup"] = "false";
    application.$["android:usesCleartextTraffic"] = "false";

    // Block these permissions in the main manifest.
    // Development permissions are added separately to the debug manifest.
    const removedPermissions = [
      "android.permission.INTERNET",
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.USE_FINGERPRINT",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ];

    for (const permission of removedPermissions) {
      const existing = manifest["uses-permission"].find(
        (entry) => entry.$["android:name"] === permission,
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

    // Required Paisa permissions.
    for (const permission of [
      "android.permission.RECEIVE_SMS",
      "android.permission.POST_NOTIFICATIONS",
    ]) {
      if (
        !manifest["uses-permission"].some(
          (entry) => entry.$["android:name"] === permission,
        )
      ) {
        manifest["uses-permission"].push({
          $: { "android:name": permission },
        });
      }
    }

    // Main Activity.
    const mainActivity = application.activity?.find((entry) =>
      [".MainActivity", `${packageName}.MainActivity`].includes(
        entry.$["android:name"],
      ),
    );

    if (!mainActivity) {
      throw new Error(
        "Could not find the Android main activity for the Paisa widget.",
      );
    }

    mainActivity["intent-filter"] ??= [];

    if (
      !mainActivity["intent-filter"].some((filter) =>
        filter.data?.some(
          (data) => data.$["android:scheme"] === WIDGET_URL_SCHEME,
        ),
      )
    ) {
      mainActivity["intent-filter"].push({
        action: [
          {
            $: {
              "android:name": "android.intent.action.VIEW",
            },
          },
        ],
        category: [
          {
            $: {
              "android:name": "android.intent.category.DEFAULT",
            },
          },
          {
            $: {
              "android:name": "android.intent.category.BROWSABLE",
            },
          },
        ],
        data: [
          {
            $: {
              "android:scheme": WIDGET_URL_SCHEME,
            },
          },
        ],
      });
    }

    // Expense Widget Receiver.
    const receiverName = `${packageName}.${COMPONENTS.receiver}`;

    application.receiver ??= [];

    if (
      !updateComponentName(
        application.receiver,
        receiverName,
        ".widget.ExpenseWidgetProvider",
      )
    ) {
      application.receiver.push({
        $: {
          "android:name": receiverName,
          "android:exported": "true",
          "android:label": "Paisa",
        },
        "intent-filter": [
          {
            action: [
              {
                $: {
                  "android:name": "android.appwidget.action.APPWIDGET_UPDATE",
                },
              },
            ],
          },
        ],
        "meta-data": [
          {
            $: {
              "android:name": "android.appwidget.provider",
              "android:resource": "@xml/expense_widget_info",
            },
          },
        ],
      });
    }

    // Paisa Add Widget Receiver.
    const addReceiverName = `${packageName}.${COMPONENTS.addReceiver}`;

    if (
      !updateComponentName(
        application.receiver,
        addReceiverName,
        ".widget.PaisaAddWidgetProvider",
      )
    ) {
      application.receiver.push({
        $: {
          "android:name": addReceiverName,
          "android:exported": "true",
          "android:label": "Paisa +",
        },
        "intent-filter": [
          {
            action: [
              {
                $: {
                  "android:name": "android.appwidget.action.APPWIDGET_UPDATE",
                },
              },
            ],
          },
        ],
        "meta-data": [
          {
            $: {
              "android:name": "android.appwidget.provider",
              "android:resource": "@xml/paisa_add_widget_info",
            },
          },
        ],
      });
    }

    // Quick Add Activity.
    const activityName = `${packageName}.${COMPONENTS.activity}`;

    application.activity ??= [];

    if (
      !updateComponentName(
        application.activity,
        activityName,
        ".widget.ExpenseQuickAddActivity",
      )
    ) {
      application.activity.push({
        $: {
          "android:name": activityName,
          "android:exported": "false",
          "android:excludeFromRecents": "true",
          "android:label": "Quick add expense",
          "android:theme": "@android:style/Theme.Material.Light.NoActionBar",
        },
      });
    }

    // Bank SMS Receiver.
    const smsReceiverName = `${packageName}.sms.receiver.BankSmsReceiver`;

    if (
      !updateComponentName(
        application.receiver,
        smsReceiverName,
        ".sms.BankSmsReceiver",
      )
    ) {
      application.receiver.push({
        $: {
          "android:name": smsReceiverName,
          "android:exported": "true",
          "android:permission": "android.permission.BROADCAST_SMS",
        },
        "intent-filter": [
          {
            $: { "android:priority": "500" },
            action: [
              {
                $: {
                  "android:name": "android.provider.Telephony.SMS_RECEIVED",
                },
              },
            ],
          },
        ],
      });
    }

    return modConfig;
  });

  // --------------------------------------------------
  // 2. Copy Native Android Files and Resources
  // --------------------------------------------------

  return withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const androidProjectRoot = modConfig.modRequest.platformProjectRoot;

      // --------------------------------------------------
      // Debug-only permissions
      // --------------------------------------------------

      const debugManifestPath = path.join(
        androidProjectRoot,
        "app",
        "src",
        "debug",
        "AndroidManifest.xml",
      );

      fs.mkdirSync(path.dirname(debugManifestPath), {
        recursive: true,
      });

      let debugManifest;

      if (fs.existsSync(debugManifestPath)) {
        debugManifest = fs.readFileSync(debugManifestPath, "utf8");
      } else {
        debugManifest = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
</manifest>`;
      }

      // Remove old debug permissions first.
      // This prevents development permissions from remaining
      // after switching to staging or production.
      for (const permission of DEBUG_ONLY_PERMISSIONS) {
        const escapedPermission = permission.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&",
        );

        const permissionTagRegex = new RegExp(
          `<uses-permission(?:-sdk-23)?\\b(?=[^>]*\\bandroid:name=["']${escapedPermission}["'])[^>]*/>\\s*`,
          "g",
        );

        debugManifest = debugManifest.replace(permissionTagRegex, "");
      }

      // Add permissions only for development.
      if (isDevelopment) {
        for (const permission of DEBUG_ONLY_PERMISSIONS) {
          const escapedPermission = permission.replace(
            /[.*+?^${}()|[\]\\]/g,
            "\\$&",
          );

          const permissionExists = new RegExp(
            `<uses-permission(?:-sdk-23)?\\b(?=[^>]*\\bandroid:name=["']${escapedPermission}["'])[^>]*/>`,
          ).test(debugManifest);

          if (!permissionExists) {
            debugManifest = debugManifest.replace(
              "</manifest>",
              `    <uses-permission android:name="${permission}" />\n</manifest>`,
            );
          }
        }
      }

      fs.writeFileSync(debugManifestPath, debugManifest, "utf8");

      // --------------------------------------------------
      // Native source directories
      // --------------------------------------------------

      const sourceRoot = path.join(__dirname, "native");

      const mainRoot = path.join(androidProjectRoot, "app", "src", "main");

      const packagePath = packageName.split(".").join(path.sep);

      // --------------------------------------------------
      // Remove stale generated files from other environments
      // --------------------------------------------------

      const KNOWN_PACKAGES = [
        "com.paisa.app",
        "com.paisa.app.dev",
        "com.paisa.app.staging",
      ];

      for (const knownPackage of KNOWN_PACKAGES) {
        const knownPackagePath = knownPackage.split(".").join(path.sep);

        // Remove only plugin-managed widget and SMS sources.
        fs.rmSync(path.join(mainRoot, "java", knownPackagePath, "widget"), {
          recursive: true,
          force: true,
        });

        fs.rmSync(path.join(mainRoot, "java", knownPackagePath, "sms"), {
          recursive: true,
          force: true,
        });

        fs.rmSync(
          path.join(mainRoot, "java", knownPackagePath, "database", "SqliteBusyRetry.kt"),
          { force: true },
        );

        // Remove only plugin-managed SMS test sources.
        fs.rmSync(
          path.join(
            androidProjectRoot,
            "app",
            "src",
            "test",
            "java",
            knownPackagePath,
            "sms",
          ),
          { recursive: true, force: true },
        );
      }

      const kotlinRoot = path.join(mainRoot, "java", packagePath, "widget");

      const resourceRoot = path.join(mainRoot, "res");

      fs.mkdirSync(kotlinRoot, { recursive: true });

      // --------------------------------------------------
      // SMS Native Files
      // --------------------------------------------------

      const smsRoot = path.join(mainRoot, "java", packagePath, "sms");

      fs.mkdirSync(smsRoot, { recursive: true });

      const databaseRoot = path.join(mainRoot, "java", packagePath, "database");
      fs.mkdirSync(databaseRoot, { recursive: true });
      const sqliteBusyRetrySource = fs.readFileSync(
        path.join(sourceRoot, "database", "SqliteBusyRetry.kt"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(databaseRoot, "SqliteBusyRetry.kt"),
        sqliteBusyRetrySource.replaceAll("__PACKAGE__", packageName),
        "utf8",
      );

      for (const [folder, filename] of [
        ["bridge", "PendingSmsChange.kt"],
        ["parser", "BankSmsParser.kt"],
        ["receiver", "BankSmsReceiver.kt"],
        ["processing", "DeferredSmsQueue.kt"],
        ["processing", "CustomSmsRuleMatcher.kt"],
        ["module", "PaisaSmsModule.kt"],
        ["module", "PaisaSmsPackage.kt"],
      ]) {
        const source = fs.readFileSync(
          path.join(sourceRoot, "sms", folder, filename),
          "utf8",
        );
        const destination = path.join(smsRoot, folder, filename);
        fs.mkdirSync(path.dirname(destination), { recursive: true });

        fs.writeFileSync(
          destination,
          source.replaceAll("__PACKAGE__", packageName),
          "utf8",
        );
      }

      const readinessSource = fs
        .readFileSync(
          path.join(sourceRoot, "sms", "receiver", "SmsDatabaseReadiness.kt"),
          "utf8",
        )
        .replaceAll("__PACKAGE__", packageName)
        .replaceAll("__SCHEMA_VERSION__", String(currentSchemaVersion));
      fs.writeFileSync(
        path.join(smsRoot, "receiver", "SmsDatabaseReadiness.kt"),
        readinessSource,
        "utf8",
      );

      // --------------------------------------------------
      // SMS Test Files
      // --------------------------------------------------

      const smsTestRoot = path.join(
        androidProjectRoot,
        "app",
        "src",
        "test",
        "java",
        packagePath,
        "sms",
      );

      fs.mkdirSync(smsTestRoot, { recursive: true });

      for (const [folder, filename] of [
        ["parser", "BankSmsParserTest.kt"],
        ["receiver", "BankSmsDatabasePathTest.kt"],
        ["receiver", "BankSmsNotificationTest.kt"],
        ["receiver", "IncomingSmsDecisionTest.kt"],
        ["processing", "DeferredSmsQueueTest.kt"],
        ["processing", "CustomSmsRuleMatcherTest.kt"],
      ]) {
        const source = fs.readFileSync(
          path.join(sourceRoot, "sms-tests", folder, filename),
          "utf8",
        );
        const destination = path.join(smsTestRoot, folder, filename);
        fs.mkdirSync(path.dirname(destination), { recursive: true });

        fs.writeFileSync(
          destination,
          source.replaceAll("__PACKAGE__", packageName),
          "utf8",
        );
      }

      // --------------------------------------------------
      // Register SMS Package in MainApplication
      // --------------------------------------------------

      const mainApplicationPath = path.join(
        mainRoot,
        "java",
        packagePath,
        "MainApplication.kt",
      );

      let mainApplication = fs.readFileSync(mainApplicationPath, "utf8");

      mainApplication = mainApplication.replace(
        /^import [^\r\n]*\.sms(?:\.module)?\.PaisaSmsPackage\r?\n/gm,
        "",
      );

      const smsPackageImport = `import ${packageName}.sms.module.PaisaSmsPackage`;
      if (!mainApplication.includes(smsPackageImport)) {
        mainApplication = mainApplication.replace(
          "import expo.modules.ExpoReactHostFactory\n",
          `import expo.modules.ExpoReactHostFactory\n${smsPackageImport}\n`,
        );
      }

      if (!mainApplication.includes("add(PaisaSmsPackage())")) {
        mainApplication = mainApplication.replace(
          "PackageList(this).packages.apply {\n",
          "PackageList(this).packages.apply {\n          add(PaisaSmsPackage())\n",
        );
      }

      fs.writeFileSync(mainApplicationPath, mainApplication, "utf8");

      // --------------------------------------------------
      // Add JUnit Dependency
      // --------------------------------------------------

      const appBuildGradlePath = path.join(
        androidProjectRoot,
        "app",
        "build.gradle",
      );

      let appBuildGradle = fs.readFileSync(appBuildGradlePath, "utf8");

      if (
        !appBuildGradle.includes('testImplementation("junit:junit:4.13.2")')
      ) {
        appBuildGradle = appBuildGradle.replace(
          'implementation("com.facebook.react:react-android")\n',
          'implementation("com.facebook.react:react-android")\n    testImplementation("junit:junit:4.13.2")\n',
        );

        fs.writeFileSync(appBuildGradlePath, appBuildGradle, "utf8");
      }

      // --------------------------------------------------
      // Widget Kotlin Files
      // --------------------------------------------------

      for (const relativePath of [
        path.join("providers", "ExpenseWidgetProvider.kt"),
        path.join("providers", "PaisaAddWidgetProvider.kt"),
        path.join("activities", "ExpenseQuickAddActivity.kt"),
        path.join("module", "WidgetModule.kt"),
      ]) {
        const source = fs.readFileSync(
          path.join(sourceRoot, "widget", relativePath),
          "utf8",
        );
        const destination = path.join(kotlinRoot, relativePath);
        fs.mkdirSync(path.dirname(destination), { recursive: true });

        fs.writeFileSync(
          destination,
          source
            .replaceAll("__PACKAGE__", packageName)
            .replaceAll("__WIDGET_SCHEME__", WIDGET_URL_SCHEME),
          "utf8",
        );
      }

      // --------------------------------------------------
      // Android Resources
      // --------------------------------------------------

      for (const folder of ["drawable", "layout", "values", "xml"]) {
        const destination = path.join(resourceRoot, folder);

        fs.mkdirSync(destination, { recursive: true });

        for (const filename of fs.readdirSync(
          path.join(sourceRoot, "res", folder),
        )) {
          fs.copyFileSync(
            path.join(sourceRoot, "res", folder, filename),
            path.join(destination, filename),
          );
        }
      }

      return modConfig;
    },
  ]);
}

function readCurrentSchemaVersion() {
  const migrationFile = path.resolve(
    __dirname,
    "..",
    "..",
    "src",
    "core",
    "database",
    "initialization",
    "migrate.ts",
  );
  const migrationSource = fs.readFileSync(migrationFile, "utf8");
  const migrationList = migrationSource.match(
    /const MIGRATIONS:[\s\S]*?=\s*\[([\s\S]*?)\r?\n\];/,
  );
  if (!migrationList) {
    throw new Error("Could not read the SQLite migration list for native SMS readiness.");
  }
  const versions = Array.from(
    migrationList[1].matchAll(/\{\s*version:\s*(\d+)\s*,/g),
    (match) => Number(match[1]),
  );
  if (versions.length === 0 || versions.some((version, index) => version !== index + 1)) {
    throw new Error("SQLite migration versions must be a contiguous sequence starting at 1.");
  }
  return versions[versions.length - 1];
}

module.exports = withExpenseWidget;
