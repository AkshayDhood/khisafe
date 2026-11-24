
const { withAppBuildGradle, withGradleProperties } = require("@expo/config-plugins");

const START_MARKER = "// KHISAFE_SIGNING_CONFIG_START";
const END_MARKER = "// KHISAFE_SIGNING_CONFIG_END";

module.exports = function withKhisafeSigning(config) {
    const appEnv = process.env.APP_ENV || "development";

    // Configure native architectures based on the build environment.
    config = withGradleProperties(config, (config) => {
        const architectures =
            appEnv === "production"
                ? "arm64-v8a"
                : "armeabi-v7a,arm64-v8a,x86,x86_64";

        const existingProperty = config.modResults.find(
            (property) =>
                property.type === "property" &&
                property.key === "reactNativeArchitectures"
        );

        if (existingProperty) {
            existingProperty.value = architectures;
        } else {
            config.modResults.push({
                type: "property",
                key: "reactNativeArchitectures",
                value: architectures,
            });
        }

        return config;
    });

    return withAppBuildGradle(config, (modConfig) => {
        let contents = modConfig.modResults.contents;

        // Remove the previously generated signing block.
        // This prevents duplicate configuration across prebuilds.
        contents = contents.replace(
            /\/\/ KHISAFE_SIGNING_CONFIG_START[\s\S]*?\/\/ KHISAFE_SIGNING_CONFIG_END/g,
            "",
        );

        let signingConfig;

        if (appEnv === "production") {
            signingConfig = `
        ${START_MARKER}

        // Production signing and APK optimization.
        android {
            defaultConfig {
                // Production APK supports ARM64 devices only.
                ndk {
                    abiFilters "arm64-v8a"
                }
            }

            signingConfigs {
                khisafeRelease {
                    def khisafeStoreFile =
                        System.getenv("KHISAFE_RELEASE_STORE_FILE") ?: System.getenv("KHISAFE_RELEASE_STORE_FILE") ?:
                        project.findProperty("KHISAFE_RELEASE_STORE_FILE")

                    def khisafeStorePassword =
                        System.getenv("KHISAFE_RELEASE_STORE_PASSWORD") ?: System.getenv("KHISAFE_RELEASE_STORE_PASSWORD") ?:
                        project.findProperty("KHISAFE_RELEASE_STORE_PASSWORD")

                    def khisafeKeyAlias =
                        System.getenv("KHISAFE_RELEASE_KEY_ALIAS") ?: System.getenv("KHISAFE_RELEASE_KEY_ALIAS") ?:
                        project.findProperty("KHISAFE_RELEASE_KEY_ALIAS")

                    def khisafeKeyPassword =
                        System.getenv("KHISAFE_RELEASE_KEY_PASSWORD") ?: System.getenv("KHISAFE_RELEASE_KEY_PASSWORD") ?:
                        project.findProperty("KHISAFE_RELEASE_KEY_PASSWORD")

                    def khisafeSigningValues = [
                        khisafeStoreFile,
                        khisafeStorePassword,
                        khisafeKeyAlias,
                        khisafeKeyPassword
                    ]

                    if (!khisafeSigningValues.every { it }) {
                        throw new GradleException(
                            "Khisafe production signing is incomplete. Check KHISAFE_RELEASE_* or KHISAFE_RELEASE_* properties."
                        )
                    }

                    def khisafeKeystoreFile = rootProject.file(khisafeStoreFile)

                    if (!khisafeKeystoreFile.exists() || !khisafeKeystoreFile.isFile()) {
                        throw new GradleException(
                            "Khisafe production keystore does not exist: " + khisafeKeystoreFile
                        )
                    }

                    storeFile = khisafeKeystoreFile
                    storeType = "pkcs12"
                    storePassword = khisafeStorePassword
                    keyAlias = khisafeKeyAlias
                    keyPassword = khisafeKeyPassword
                }
            }

            buildTypes {
                release {
                    signingConfig signingConfigs.khisafeRelease

                    // APK size optimization.
                    minifyEnabled true
                    shrinkResources true
                    crunchPngs true
                }
            }
        }

        ${END_MARKER}
    `;
        } else {
            signingConfig = `
        ${START_MARKER}

        // Development and staging use the debug signing key.
        android {
            buildTypes {
                release {
                    signingConfig signingConfigs.debug

                    // Keep development and staging builds easier to debug.
                    minifyEnabled false
                    shrinkResources false
                }
            }
        }

        ${END_MARKER}
     `;
        }

        contents = `${contents.trimEnd()}\n\n${signingConfig}`;
        modConfig.modResults.contents = contents;

        return modConfig;
    });
};
