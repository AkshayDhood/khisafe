const fs = require("node:fs");
const path = require("node:path");

const {
    withAndroidManifest,
    withDangerousMod,
} = require("@expo/config-plugins");

const COMPONENTS = {
    receiver: "widget.providers.ExpenseWidgetProvider",
    addReceiver: "widget.providers.KhisafeAddWidgetProvider",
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

function registerWidgetPackage(mainApplicationPath, packageName) {
    if (!fs.existsSync(mainApplicationPath)) {
        throw new Error(
            `Khisafe Widgets: MainApplication.kt not found: ${mainApplicationPath}`,
        );
    }

    let contents = fs.readFileSync(mainApplicationPath, "utf8");
    const newline = contents.includes("\r\n") ? "\r\n" : "\n";
    const importLine = `import ${packageName}.widget.module.WidgetPackage`;

    // Remove any stale WidgetPackage import (for example when switching build variants)
    contents = contents.replace(
        /^import [^\r\n]*\.widget(?:\.module)?\.WidgetPackage\r?\n/gm,
        "",
    );

    if (!contents.includes(importLine)) {
        const importAnchor = /(import expo\.modules\.ExpoReactHostFactory\r?\n)/;
        if (!importAnchor.test(contents)) {
            throw new Error(
                "Khisafe Widgets: could not locate the import insertion point in MainApplication.kt.",
            );
        }
        contents = contents.replace(
            importAnchor,
            `$1${importLine}${newline}`,
        );
    }

    if (!contents.includes("add(WidgetPackage())")) {
        const registrationAnchor = /(PackageList\(this\)\.packages\.apply \{\r?\n)/;
        if (!registrationAnchor.test(contents)) {
            throw new Error(
                "Khisafe Widgets: could not locate the native package registration point in MainApplication.kt.",
            );
        }
        contents = contents.replace(
            registrationAnchor,
            `$1          add(WidgetPackage())${newline}`,
        );
    }

    fs.writeFileSync(mainApplicationPath, contents, "utf8");
}

function withKhisafeWidgets(config) {
    const packageName = config.android && config.android.package;

    if (!packageName) {
        throw new Error(
            "Set expo.android.package before enabling Khisafe widgets.",
        );
    }

    const WIDGET_URL_SCHEME = config.scheme || "khisafe";
    const URL_SCHEME_METADATA = `${packageName}.url_scheme`;

    // --------------------------------------------------
    // 1. Widget Android Manifest Configuration
    // --------------------------------------------------

    config = withAndroidManifest(config, (modConfig) => {
        const manifest = modConfig.modResults.manifest;
        const application = manifest.application?.[0];

        if (!application) {
            throw new Error(
                "Could not find the Android application manifest entry for Khisafe widgets.",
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

        // Main Activity URL scheme.
        const mainActivity = application.activity?.find((entry) =>
            [".MainActivity", `${packageName}.MainActivity`].includes(
                entry.$["android:name"],
            ),
        );

        if (!mainActivity) {
            throw new Error(
                "Could not find the Android main activity for Khisafe widgets.",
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

        application.receiver ??= [];

        // Expense Widget Receiver.
        const receiverName = `${packageName}.${COMPONENTS.receiver}`;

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
                    "android:label": "Khisafe",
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

        // Khisafe Add Widget Receiver.
        const addReceiverName = `${packageName}.${COMPONENTS.addReceiver}`;

        if (
            !updateComponentName(
                application.receiver,
                addReceiverName,
                ".widget.KhisafeAddWidgetProvider",
            )
        ) {
            application.receiver.push({
                $: {
                    "android:name": addReceiverName,
                    "android:exported": "true",
                    "android:label": "Khisafe +",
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
                            "android:resource": "@xml/khisafe_add_widget_info",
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

        return modConfig;
    });

    // --------------------------------------------------
    // 2. Copy Widget Kotlin Files and Resources
    // --------------------------------------------------

    return withDangerousMod(config, [
        "android",
        async (modConfig) => {
            const androidProjectRoot = modConfig.modRequest.platformProjectRoot;
            const sourceRoot = path.join(__dirname, "native");
            const mainRoot = path.join(androidProjectRoot, "app", "src", "main");

            const packagePath = packageName.split(".").join(path.sep);
            const resourceRoot = path.join(mainRoot, "res");

            // --------------------------------------------------
            // Remove stale generated widget files
            // --------------------------------------------------

            const KNOWN_PACKAGES = [
                "com.khisafe.app",
                "com.khisafe.app.dev",
                "com.khisafe.app.staging",
            ];

            for (const knownPackage of KNOWN_PACKAGES) {
                const knownPackagePath = knownPackage.split(".").join(path.sep);

                fs.rmSync(
                    path.join(mainRoot, "java", knownPackagePath, "widget"),
                    {
                        recursive: true,
                        force: true,
                    },
                );
            }

            // --------------------------------------------------
            // Widget Kotlin Files
            // --------------------------------------------------

            const kotlinRoot = path.join(
                mainRoot,
                "java",
                packagePath,
                "widget",
            );

            for (const relativePath of [
                path.join("providers", "ExpenseWidgetProvider.kt"),
                path.join("providers", "KhisafeAddWidgetProvider.kt"),
                path.join("activities", "ExpenseQuickAddActivity.kt"),
                path.join("module", "WidgetModule.kt"),
                path.join("module", "WidgetPackage.kt"),
            ]) {
                const source = fs.readFileSync(
                    path.join(sourceRoot, "widget", relativePath),
                    "utf8",
                );

                const destination = path.join(kotlinRoot, relativePath);

                fs.mkdirSync(path.dirname(destination), {
                    recursive: true,
                });

                fs.writeFileSync(
                    destination,
                    source
                        .replaceAll("__PACKAGE__", packageName)
                        .replaceAll("__WIDGET_SCHEME__", WIDGET_URL_SCHEME),
                    "utf8",
                );
            }

            // --------------------------------------------------
            // Widget Android Resources
            // --------------------------------------------------

            for (const folder of ["drawable", "layout", "values", "xml"]) {
                const destination = path.join(resourceRoot, folder);

                fs.mkdirSync(destination, {
                    recursive: true,
                });

                for (const filename of fs.readdirSync(
                    path.join(sourceRoot, "res", folder),
                )) {
                    fs.copyFileSync(
                        path.join(sourceRoot, "res", folder, filename),
                        path.join(destination, filename),
                    );
                }
            }

            registerWidgetPackage(
                path.join(mainRoot, "java", packagePath, "MainApplication.kt"),
                packageName,
            );

            return modConfig;
        },
    ]);
}

withKhisafeWidgets.registerWidgetPackage = registerWidgetPackage;
module.exports = withKhisafeWidgets;
