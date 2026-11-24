const fs = require("node:fs");
const path = require("node:path");

const {
    withAndroidManifest,
    withAppBuildGradle,
    withDangerousMod,
} = require("@expo/config-plugins");

const BIOMETRIC_DEPENDENCY = "implementation 'androidx.biometric:biometric:1.1.0'";

function addBiometricDependency(buildGradleContents) {
    if (buildGradleContents.includes("androidx.biometric:biometric")) {
        return buildGradleContents;
    }
    return buildGradleContents.replace(
        /dependencies\s*\{/,
        `dependencies {\n    ${BIOMETRIC_DEPENDENCY}`,
    );
}

const DEBUG_ONLY_PERMISSIONS = [
    "android.permission.INTERNET",
    "android.permission.SYSTEM_ALERT_WINDOW",
];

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

function withKhisafeNative(config) {
    const packageName = config.android && config.android.package;

    if (!packageName) {
        throw new Error(
            "Set expo.android.package before enabling Khisafe native Android integrations.",
        );
    }

    const appEnv = config.extra?.appEnv;
    const isDevelopment = appEnv === "development";

    const currentSchemaVersion = readCurrentSchemaVersion();

    // --------------------------------------------------
    // Android App Build Gradle Dependencies (AndroidX Biometric)
    // --------------------------------------------------

    config = withAppBuildGradle(config, (modConfig) => {
        modConfig.modResults.contents = addBiometricDependency(
            modConfig.modResults.contents,
        );
        return modConfig;
    });

    // --------------------------------------------------
    // 1. Android Manifest Configuration
    // --------------------------------------------------

    config = withAndroidManifest(config, (modConfig) => {
        const manifest = modConfig.modResults.manifest;
        const application = manifest.application?.[0];

        if (!application) {
            throw new Error(
                "Could not find the Android application manifest entry for Khisafe.",
            );
        }

        manifest.$["xmlns:tools"] =
            "http://schemas.android.com/tools";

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

        // Required Khisafe permissions.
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

        // Bank SMS Receiver.
        const smsReceiverName =
            `${packageName}.sms.receiver.BankSmsReceiver`;

        application.receiver ??= [];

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
                                    "android:name":
                                        "android.provider.Telephony.SMS_RECEIVED",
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
    // 2. Copy Native Android Files
    // --------------------------------------------------

    return withDangerousMod(config, [
        "android",
        async (modConfig) => {
            const androidProjectRoot =
                modConfig.modRequest.platformProjectRoot;

            const sourceRoot = path.join(__dirname, "native");

            const mainRoot = path.join(
                androidProjectRoot,
                "app",
                "src",
                "main",
            );

            const packagePath = packageName.split(".").join(path.sep);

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
            for (const permission of DEBUG_ONLY_PERMISSIONS) {
                const escapedPermission = permission.replace(
                    /[.*+?^${}()|[\]\\]/g,
                    "\\$&",
                );

                const permissionTagRegex = new RegExp(
                    `<uses-permission(?:-sdk-23)?\\b(?=[^>]*\\bandroid:name=["']${escapedPermission}["'])[^>]*/>\\s*`,
                    "g",
                );

                debugManifest = debugManifest.replace(
                    permissionTagRegex,
                    "",
                );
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

            const smsRoot = path.join(
                mainRoot,
                "java",
                packagePath,
                "sms",
            );

            const securityRoot = path.join(
                mainRoot,
                "java",
                packagePath,
                "security",
            );

            // --------------------------------------------------
            // Remove stale generated SMS and Security files
            // --------------------------------------------------

            const KNOWN_PACKAGES = [
                "com.khisafe.app",
                "com.khisafe.app.dev",
                "com.khisafe.app.staging",
            ];

            for (const knownPackage of KNOWN_PACKAGES) {
                const knownPackagePath = knownPackage
                    .split(".")
                    .join(path.sep);

                // Remove only plugin-managed SMS sources.
                fs.rmSync(
                    path.join(
                        mainRoot,
                        "java",
                        knownPackagePath,
                        "sms",
                    ),
                    {
                        recursive: true,
                        force: true,
                    },
                );

                fs.rmSync(
                    path.join(
                        mainRoot,
                        "java",
                        knownPackagePath,
                        "security",
                    ),
                    {
                        recursive: true,
                        force: true,
                    },
                );

                fs.rmSync(
                    path.join(
                        mainRoot,
                        "java",
                        knownPackagePath,
                        "database",
                        "SqliteBusyRetry.kt",
                    ),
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
                    {
                        recursive: true,
                        force: true,
                    },
                );
            }

            fs.mkdirSync(smsRoot, { recursive: true });

            // --------------------------------------------------
            // SMS Native Files
            // --------------------------------------------------

            for (const [folder, filename] of [
                ["bridge", "PendingSmsChange.kt"],
                ["parser", "BankSmsParser.kt"],
                ["parser", "BankSenderRegistry.kt"],
                ["receiver", "BankSmsReceiver.kt"],
                ["processing", "DeferredSmsQueue.kt"],
                ["processing", "CustomSmsRuleMatcher.kt"],
                ["module", "KhisafeSmsModule.kt"],
                ["module", "KhisafeExportModule.kt"],
                ["module", "KhisafeSmsPackage.kt"],
            ]) {
                const source = fs.readFileSync(
                    path.join(sourceRoot, "sms", folder, filename),
                    "utf8",
                );

                const destination = path.join(
                    smsRoot,
                    folder,
                    filename,
                );

                fs.mkdirSync(path.dirname(destination), {
                    recursive: true,
                });

                fs.writeFileSync(
                    destination,
                    source.replaceAll("__PACKAGE__", packageName),
                    "utf8",
                );
            }

            // SMS database readiness file.
            const readinessSource = fs
                .readFileSync(
                    path.join(
                        sourceRoot,
                        "sms",
                        "receiver",
                        "SmsDatabaseReadiness.kt",
                    ),
                    "utf8",
                )
                .replaceAll("__PACKAGE__", packageName)
                .replaceAll(
                    "__SCHEMA_VERSION__",
                    String(currentSchemaVersion),
                );

            fs.writeFileSync(
                path.join(
                    smsRoot,
                    "receiver",
                    "SmsDatabaseReadiness.kt",
                ),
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

                const destination = path.join(
                    smsTestRoot,
                    folder,
                    filename,
                );

                fs.mkdirSync(path.dirname(destination), {
                    recursive: true,
                });

                fs.writeFileSync(
                    destination,
                    source.replaceAll("__PACKAGE__", packageName),
                    "utf8",
                );
            }

            // --------------------------------------------------
            // Register SMS and Security Packages in MainApplication
            // --------------------------------------------------

            // --------------------------------------------------
            // Security Native Files
            // --------------------------------------------------

            fs.mkdirSync(securityRoot, { recursive: true });

            for (const filename of [
                "VaultKeyManager.kt",
                "KhisafeAuthModule.kt",
                "KhisafeAuthPackage.kt",
            ]) {
                const source = fs.readFileSync(
                    path.join(sourceRoot, "security", filename),
                    "utf8",
                );

                const destination = path.join(
                    securityRoot,
                    filename,
                );

                fs.writeFileSync(
                    destination,
                    source.replaceAll("__PACKAGE__", packageName),
                    "utf8",
                );
            }

            const mainApplicationPath = path.join(
                mainRoot,
                "java",
                packagePath,
                "MainApplication.kt",
            );

            let mainApplication = fs.readFileSync(
                mainApplicationPath,
                "utf8",
            );

            mainApplication = mainApplication.replace(
                /^import [^\r\n]*\.sms(?:\.module)?\.KhisafeSmsPackage\r?\n/gm,
                "",
            );

            mainApplication = mainApplication.replace(
                /^import [^\r\n]*\.security\.KhisafeAuthPackage\r?\n/gm,
                "",
            );

            const smsPackageImport =
                `import ${packageName}.sms.module.KhisafeSmsPackage`;
            const authPackageImport =
                `import ${packageName}.security.KhisafeAuthPackage`;

            if (!mainApplication.includes(smsPackageImport)) {
                mainApplication = mainApplication.replace(
                    "import expo.modules.ExpoReactHostFactory\n",
                    `import expo.modules.ExpoReactHostFactory\n${smsPackageImport}\n`,
                );
            }

            if (!mainApplication.includes(authPackageImport)) {
                mainApplication = mainApplication.replace(
                    "import expo.modules.ExpoReactHostFactory\n",
                    `import expo.modules.ExpoReactHostFactory\n${authPackageImport}\n`,
                );
            }

            if (!mainApplication.includes("add(KhisafeSmsPackage())")) {
                mainApplication = mainApplication.replace(
                    "PackageList(this).packages.apply {\n",
                    "PackageList(this).packages.apply {\n          add(KhisafeSmsPackage())\n",
                );
            }

            if (!mainApplication.includes("add(KhisafeAuthPackage())")) {
                mainApplication = mainApplication.replace(
                    "PackageList(this).packages.apply {\n",
                    "PackageList(this).packages.apply {\n          add(KhisafeAuthPackage())\n",
                );
            }

            fs.writeFileSync(
                mainApplicationPath,
                mainApplication,
                "utf8",
            );

            // --------------------------------------------------
            // Add JUnit Dependency
            // --------------------------------------------------

            const appBuildGradlePath = path.join(
                androidProjectRoot,
                "app",
                "build.gradle",
            );

            let appBuildGradle = fs.readFileSync(
                appBuildGradlePath,
                "utf8",
            );

            appBuildGradle = addBiometricDependency(appBuildGradle);

            if (
                !appBuildGradle.includes(
                    'testImplementation("junit:junit:4.13.2")',
                )
            ) {
                appBuildGradle = appBuildGradle.replace(
                    'implementation("com.facebook.react:react-android")\n',
                    'implementation("com.facebook.react:react-android")\n    testImplementation("junit:junit:4.13.2")\n',
                );
            }

            if (!appBuildGradle.includes('buildConfigField "String", "APP_ENV"')) {
                appBuildGradle = appBuildGradle.replace(
                    'buildConfigField "String", "REACT_NATIVE_RELEASE_LEVEL"',
                    `buildConfigField "String", "APP_ENV", "\\"\${System.getenv('APP_ENV') ?: '${appEnv}'}\\""\n        buildConfigField "String", "REACT_NATIVE_RELEASE_LEVEL"`
                );
            }

            fs.writeFileSync(
                appBuildGradlePath,
                appBuildGradle,
                "utf8",
            );

            const stringsXmlPath = path.join(
                androidProjectRoot,
                "app",
                "src",
                "main",
                "res",
                "values",
                "strings.xml"
            );
            if (fs.existsSync(stringsXmlPath)) {
                let stringsXml = fs.readFileSync(stringsXmlPath, "utf8");
                if (stringsXml.includes('name="app_env"')) {
                    stringsXml = stringsXml.replace(
                        /<string name="app_env"[^>]*>.*?<\/string>/,
                        `<string name="app_env" translatable="false">${appEnv}</string>`
                    );
                } else {
                    stringsXml = stringsXml.replace(
                        "</resources>",
                        `  <string name="app_env" translatable="false">${appEnv}</string>\n</resources>`
                    );
                }
                fs.writeFileSync(stringsXmlPath, stringsXml, "utf8");
            }

            return modConfig;
        },
    ]);
}

module.exports = withKhisafeNative;
