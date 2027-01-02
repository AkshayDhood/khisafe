const fs = require("node:fs");
const path = require("node:path");

const {
    withAndroidManifest,
    withAppBuildGradle,
    withDangerousMod,
} = require("@expo/config-plugins");

const BIOMETRIC_DEPENDENCY = "implementation 'androidx.biometric:biometric:1.1.0'";
const WORK_MANAGER_DEPENDENCY = "implementation 'androidx.work:work-runtime-ktx:2.10.5'";

const DEBUG_ONLY_PERMISSIONS = [
    "android.permission.SYSTEM_ALERT_WINDOW",
];

const ALWAYS_REMOVED_PERMISSIONS = [
    "android.permission.USE_FINGERPRINT",
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
];

const REQUIRED_PERMISSIONS = [
    "android.permission.INTERNET",
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.WAKE_LOCK",
    "android.permission.RECEIVE_SMS",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.RECEIVE_BOOT_COMPLETED",
    "android.permission.SCHEDULE_EXACT_ALARM",
];

const KNOWN_PACKAGES = [
    "com.khisafe.app",
    "com.khisafe.app.dev",
];

const SMS_SOURCE_FILES = [
    ["bridge", "PendingSmsChange.kt"],
    ["parser", "BankSmsParser.kt"],
    ["parser", "BankSenderRegistry.kt"],
    ["receiver", "BankSmsReceiver.kt"],
    ["receiver", "SmsRefundMatcher.kt"],
    ["processing", "DeferredSmsQueue.kt"],
    ["processing", "CustomSmsRuleMatcher.kt"],
    ["module", "KhisafeSmsModule.kt"],
    ["module", "KhisafeExportModule.kt"],
    ["module", "KhisafeSmsPackage.kt"],
];

const SMS_TEST_FILES = [
    ["parser", "BankSmsParserTest.kt"],
    ["parser", "BankSenderRegistryTest.kt"],
    ["receiver", "BankSmsDatabasePathTest.kt"],
    ["receiver", "BankSmsNotificationTest.kt"],
    ["receiver", "IncomingSmsDecisionTest.kt"],
    ["receiver", "SmsRefundMatcherTest.kt"],
    ["processing", "DeferredSmsQueueTest.kt"],
    ["processing", "CustomSmsRuleMatcherTest.kt"],
];

const SECURITY_SOURCE_FILES = [
    "KhisafeAuthModule.kt",
    "KhisafeAuthPackage.kt",
    "KhisafeFingerprintModule.kt",
    "ReferenceFingerprint.kt",
];

const GMAIL_SOURCE_FILES = [
    "GmailSyncWorker.kt",
    "KhisafeGmailSyncModule.kt",
];

const DRIVE_SOURCE_FILES = [
    "DriveBackupNotifications.kt",
    "DriveBackupWorker.kt",
    "KhisafeDriveBackupModule.kt",
];

function addWorkManagerDependency(buildGradleContents) {
    if (buildGradleContents.includes("androidx.work:work-runtime-ktx")) {
        return buildGradleContents;
    }
    return buildGradleContents.replace(
        /dependencies\s*\{/,
        `dependencies {\n    ${WORK_MANAGER_DEPENDENCY}`,
    );
}

function addBiometricDependency(buildGradleContents) {
    if (buildGradleContents.includes("androidx.biometric:biometric")) {
        return buildGradleContents;
    }
    return buildGradleContents.replace(
        /dependencies\s*\{/,
        `dependencies {\n    ${BIOMETRIC_DEPENDENCY}`,
    );
}

function updateComponentName(entries, targetName, previousSuffix) {
    const component = entries.find((entry) => {
        const name = entry.$["android:name"];
        return name === targetName || name?.endsWith(previousSuffix);
    });

    if (!component) return false;

    component.$["android:name"] = targetName;
    return true;
}

function readCurrentSchemaVersion() {
    const schemaVersionFile = path.resolve(
        __dirname,
        "..",
        "..",
        "src",
        "core",
        "database",
        "schemaVersion.json",
    );

    if (!fs.existsSync(schemaVersionFile)) {
        throw new Error(
            "Could not find canonical schemaVersion.json for native Android integrations.",
        );
    }

    const data = JSON.parse(fs.readFileSync(schemaVersionFile, "utf8"));
    const version = Number(data.version);

    if (!Number.isInteger(version) || version <= 0) {
        throw new Error(
            `Invalid schema version in schemaVersion.json: ${data.version}`,
        );
    }

    return version;
}

function ensurePermissions(manifest, permissions) {
    for (const permission of permissions) {
        const exists = manifest["uses-permission"].some(
            (entry) => entry.$["android:name"] === permission,
        );
        if (!exists) {
            manifest["uses-permission"].push({
                $: { "android:name": permission },
            });
        }
    }
}

function setRemovedPermissions(manifest, permissions) {
    for (const permission of permissions) {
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
}

function stripRemovedPermissions(manifest, permissions) {
    const permissionSet = new Set(permissions);
    manifest["uses-permission"] = manifest["uses-permission"].filter(
        (entry) =>
            !(
                permissionSet.has(entry.$["android:name"]) &&
                entry.$["tools:node"] === "remove"
            ),
    );
}

function configureManifest(manifest, packageName, isDevelopment) {
    const application = manifest.application?.[0];

    if (!application) {
        throw new Error(
            "Could not find the Android application manifest entry for Khisafe.",
        );
    }

    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
    manifest["uses-permission"] ??= [];

    application.$["android:allowBackup"] = "false";
    application.$["android:usesCleartextTraffic"] = "false";

    if (isDevelopment) {
        // Keep SYSTEM_ALERT_WINDOW available to debug/debugOptimized builds without
        // main-manifest tools:node="remove" conflicts.
        stripRemovedPermissions(manifest, DEBUG_ONLY_PERMISSIONS);
    }

    const removedPermissions = isDevelopment
        ? ALWAYS_REMOVED_PERMISSIONS
        : [...DEBUG_ONLY_PERMISSIONS, ...ALWAYS_REMOVED_PERMISSIONS];

    setRemovedPermissions(manifest, removedPermissions);
    ensurePermissions(manifest, REQUIRED_PERMISSIONS);

    const smsReceiverName = `${packageName}.sms.receiver.BankSmsReceiver`;
    application.receiver ??= [];

    if (!updateComponentName(application.receiver, smsReceiverName, ".sms.BankSmsReceiver")) {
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

    const birthdayReceiverName = `${packageName}.birthday.BirthdayAlarmReceiver`;
    if (!updateComponentName(application.receiver, birthdayReceiverName, ".birthday.BirthdayAlarmReceiver")) {
        application.receiver.push({
            $: {
                "android:name": birthdayReceiverName,
                "android:enabled": "true",
                "android:exported": "false",
            },
            "intent-filter": [
                {
                    action: [
                        { $: { "android:name": "android.intent.action.BOOT_COMPLETED" } },
                        { $: { "android:name": "android.intent.action.MY_PACKAGE_REPLACED" } },
                        { $: { "android:name": "android.intent.action.TIME_SET" } },
                        { $: { "android:name": "android.intent.action.TIMEZONE_CHANGED" } },
                        { $: { "android:name": "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" } },
                    ],
                },
            ],
        });
    }
}

function syncDebugManifestPermissions(androidProjectRoot, isDevelopment) {
    const debugManifestPath = path.join(
        androidProjectRoot,
        "app",
        "src",
        "debug",
        "AndroidManifest.xml",
    );

    fs.mkdirSync(path.dirname(debugManifestPath), { recursive: true });

    let debugManifest = fs.existsSync(debugManifestPath)
        ? fs.readFileSync(debugManifestPath, "utf8")
        : `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n</manifest>\n`;

    for (const permission of DEBUG_ONLY_PERMISSIONS) {
        const escaped = permission.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const permissionTagRegex = new RegExp(
            `[ \\t]*<uses-permission(?:-sdk-23)?\\b(?=[^>]*\\bandroid:name=["']${escaped}["'])[^>]*/>\\r?\\n?`,
            "g",
        );
        debugManifest = debugManifest.replace(permissionTagRegex, "");
    }

    if (isDevelopment) {
        const additions = DEBUG_ONLY_PERMISSIONS.map(
            (permission) => `    <uses-permission android:name="${permission}" />`,
        ).join("\n");
        debugManifest = debugManifest.replace(
            "</manifest>",
            `${additions}\n</manifest>`,
        );
    }

    fs.writeFileSync(debugManifestPath, debugManifest, "utf8");
}

function cleanStaleGeneratedSources(androidProjectRoot, mainRoot) {
    for (const knownPackage of KNOWN_PACKAGES) {
        const knownPackagePath = knownPackage.split(".").join(path.sep);

        for (const folder of ["sms", "security", "birthday", "notification", "gmail", "drive"]) {
            fs.rmSync(path.join(mainRoot, "java", knownPackagePath, folder), {
                recursive: true,
                force: true,
            });
        }

        for (const folder of ["sms", "birthday", "notification"]) {
            fs.rmSync(
                path.join(androidProjectRoot, "app", "src", "test", "java", knownPackagePath, folder),
                { recursive: true, force: true },
            );
        }
    }
}

function copyTemplateFile(sourcePath, destinationPath, replacements) {
    let contents = fs.readFileSync(sourcePath, "utf8");
    for (const [token, value] of Object.entries(replacements)) {
        contents = contents.replaceAll(token, value);
    }
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    fs.writeFileSync(destinationPath, contents, "utf8");
}

function registerNativePackages(mainApplicationPath, packageName) {
    let contents = fs.readFileSync(mainApplicationPath, "utf8");

    contents = contents.replace(
        /^import [^\r\n]*\.sms(?:\.module)?\.KhisafeSmsPackage\r?\n/gm,
        "",
    );
    contents = contents.replace(
        /^import [^\r\n]*\.security\.KhisafeAuthPackage\r?\n/gm,
        "",
    );

    const imports = [
        `import ${packageName}.sms.module.KhisafeSmsPackage`,
        `import ${packageName}.security.KhisafeAuthPackage`,
    ];

    for (const importLine of imports) {
        if (!contents.includes(importLine)) {
            contents = contents.replace(
                /(^import expo\.modules\.ExpoReactHostFactory\r?\n)/m,
                `$1${importLine}\n`,
            );
        }
    }

    for (const registration of ["add(KhisafeSmsPackage())", "add(KhisafeAuthPackage())"]) {
        if (!contents.includes(registration)) {
            contents = contents.replace(
                "PackageList(this).packages.apply {\n",
                `PackageList(this).packages.apply {\n          ${registration}\n`,
            );
        }
    }

    fs.writeFileSync(mainApplicationPath, contents, "utf8");
}

function updateAppBuildGradle(appBuildGradlePath, appEnv) {
    let contents = fs.readFileSync(appBuildGradlePath, "utf8");
    contents = addBiometricDependency(contents);
    contents = addWorkManagerDependency(contents);

    if (!contents.includes('testImplementation("junit:junit:4.13.2")')) {
        contents = contents.replace(
            'implementation("com.facebook.react:react-android")\n',
            'implementation("com.facebook.react:react-android")\n    testImplementation("junit:junit:4.13.2")\n',
        );
    }

    if (!contents.includes('testImplementation("org.robolectric:robolectric:4.16.1")')) {
        contents = contents.replace(
            'testImplementation("junit:junit:4.13.2")',
            'testImplementation("junit:junit:4.13.2")\n    testImplementation("org.robolectric:robolectric:4.16.1")',
        );
    }

    if (!contents.includes("unitTests.includeAndroidResources = true")) {
        contents = contents.replace(
            /android\s*\{/,
            "android {\n    testOptions { unitTests.includeAndroidResources = true }",
        );
    }

    if (!contents.includes('buildConfigField "String", "APP_ENV"')) {
        contents = contents.replace(
            'buildConfigField "String", "REACT_NATIVE_RELEASE_LEVEL"',
            `buildConfigField "String", "APP_ENV", "\\"\${System.getenv('APP_ENV') ?: '${appEnv}'}\\""\n        buildConfigField "String", "REACT_NATIVE_RELEASE_LEVEL"`,
        );
    }

    fs.writeFileSync(appBuildGradlePath, contents, "utf8");
}

function updateStringsXml(stringsXmlPath, appEnv) {
    if (!fs.existsSync(stringsXmlPath)) return;

    let stringsXml = fs.readFileSync(stringsXmlPath, "utf8");
    if (stringsXml.includes('name="app_env"')) {
        stringsXml = stringsXml.replace(
            /<string name="app_env"[^>]*>.*?<\/string>/,
            `<string name="app_env" translatable="false">${appEnv}</string>`,
        );
    } else {
        stringsXml = stringsXml.replace(
            "</resources>",
            `  <string name="app_env" translatable="false">${appEnv}</string>\n</resources>`,
        );
    }
    fs.writeFileSync(stringsXmlPath, stringsXml, "utf8");
}

function withKhisafeNative(config) {
    const packageName = config.android && config.android.package;

    if (!packageName) {
        throw new Error(
            "Set expo.android.package before enabling Khisafe native Android integrations.",
        );
    }

    const appEnv = config.extra?.appEnv ?? "development";
    const isDevelopment = appEnv === "development";
    const currentSchemaVersion = readCurrentSchemaVersion();

    config = withAppBuildGradle(config, (modConfig) => {
        modConfig.modResults.contents = addBiometricDependency(
            modConfig.modResults.contents,
        );
        modConfig.modResults.contents = addWorkManagerDependency(
            modConfig.modResults.contents,
        );
        return modConfig;
    });

    config = withAndroidManifest(config, (modConfig) => {
        configureManifest(modConfig.modResults.manifest, packageName, isDevelopment);
        return modConfig;
    });

    return withDangerousMod(config, [
        "android",
        async (modConfig) => {
            const androidProjectRoot = modConfig.modRequest.platformProjectRoot;
            const sourceRoot = path.join(__dirname, "native");
            const mainRoot = path.join(androidProjectRoot, "app", "src", "main");
            const packagePath = packageName.split(".").join(path.sep);

            syncDebugManifestPermissions(androidProjectRoot, isDevelopment);
            cleanStaleGeneratedSources(androidProjectRoot, mainRoot);

            const smsRoot = path.join(mainRoot, "java", packagePath, "sms");
            const smsTestRoot = path.join(
                androidProjectRoot,
                "app",
                "src",
                "test",
                "java",
                packagePath,
                "sms",
            );
            const securityRoot = path.join(mainRoot, "java", packagePath, "security");
            const gmailRoot = path.join(mainRoot, "java", packagePath, "gmail");
            const driveRoot = path.join(mainRoot, "java", packagePath, "drive");
            const birthdayRoot = path.join(mainRoot, "java", packagePath, "birthday");
            const birthdayTestRoot = path.join(
                androidProjectRoot,
                "app",
                "src",
                "test",
                "java",
                packagePath,
                "birthday",
            );

            const baseReplacements = { __PACKAGE__: packageName };

            for (const [folder, filename] of SMS_SOURCE_FILES) {
                copyTemplateFile(
                    path.join(sourceRoot, "sms", folder, filename),
                    path.join(smsRoot, folder, filename),
                    baseReplacements,
                );
            }

            copyTemplateFile(
                path.join(sourceRoot, "sms", "receiver", "SmsDatabaseReadiness.kt"),
                path.join(smsRoot, "receiver", "SmsDatabaseReadiness.kt"),
                {
                    __PACKAGE__: packageName,
                    __SCHEMA_VERSION__: String(currentSchemaVersion),
                },
            );

            for (const [folder, filename] of SMS_TEST_FILES) {
                copyTemplateFile(
                    path.join(sourceRoot, "sms-tests", folder, filename),
                    path.join(smsTestRoot, folder, filename),
                    baseReplacements,
                );
            }

            for (const filename of SECURITY_SOURCE_FILES) {
                copyTemplateFile(
                    path.join(sourceRoot, "security", filename),
                    path.join(securityRoot, filename),
                    baseReplacements,
                );
            }

            for (const filename of GMAIL_SOURCE_FILES) {
                copyTemplateFile(
                    path.join(sourceRoot, "gmail", filename),
                    path.join(gmailRoot, filename),
                    baseReplacements,
                );
            }

            for (const filename of DRIVE_SOURCE_FILES) {
                copyTemplateFile(
                    path.join(sourceRoot, "drive", filename),
                    path.join(driveRoot, filename),
                    baseReplacements,
                );
            }

            for (const filename of fs.readdirSync(path.join(sourceRoot, "birthday"))) {
                if (!filename.endsWith(".kt")) continue;
                copyTemplateFile(
                    path.join(sourceRoot, "birthday", filename),
                    path.join(birthdayRoot, filename),
                    baseReplacements,
                );
            }
            for (const filename of fs.readdirSync(path.join(sourceRoot, "birthday-tests"))) {
                if (!filename.endsWith(".kt")) continue;
                copyTemplateFile(
                    path.join(sourceRoot, "birthday-tests", filename),
                    path.join(birthdayTestRoot, filename),
                    baseReplacements,
                );
            }

            registerNativePackages(
                path.join(mainRoot, "java", packagePath, "MainApplication.kt"),
                packageName,
            );
            updateAppBuildGradle(
                path.join(androidProjectRoot, "app", "build.gradle"),
                appEnv,
            );
            updateStringsXml(
                path.join(mainRoot, "res", "values", "strings.xml"),
                appEnv,
            );

            return modConfig;
        },
    ]);
}

module.exports = withKhisafeNative;
