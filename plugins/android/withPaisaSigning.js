
const { withAppBuildGradle, withGradleProperties } = require("@expo/config-plugins");

const START_MARKER = "// PAISA_SIGNING_CONFIG_START";
const END_MARKER = "// PAISA_SIGNING_CONFIG_END";

module.exports = function withPaisaSigning(config) {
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

        // Remove the previously generated Paisa signing block.
        // This prevents duplicate configuration across prebuilds.
        contents = contents.replace(
            /\/\/ PAISA_SIGNING_CONFIG_START[\s\S]*?\/\/ PAISA_SIGNING_CONFIG_END/g,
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
                paisaRelease {
                    def paisaStoreFile =
                        System.getenv("PAISA_RELEASE_STORE_FILE") ?:
                        project.findProperty("PAISA_RELEASE_STORE_FILE")

                    def paisaStorePassword =
                        System.getenv("PAISA_RELEASE_STORE_PASSWORD") ?:
                        project.findProperty("PAISA_RELEASE_STORE_PASSWORD")

                    def paisaKeyAlias =
                        System.getenv("PAISA_RELEASE_KEY_ALIAS") ?:
                        project.findProperty("PAISA_RELEASE_KEY_ALIAS")

                    def paisaKeyPassword =
                        System.getenv("PAISA_RELEASE_KEY_PASSWORD") ?:
                        project.findProperty("PAISA_RELEASE_KEY_PASSWORD")

                    def paisaSigningValues = [
                        paisaStoreFile,
                        paisaStorePassword,
                        paisaKeyAlias,
                        paisaKeyPassword
                    ]

                    if (!paisaSigningValues.every { it }) {
                        throw new GradleException(
                            "Paisa production signing is incomplete. Check PAISA_RELEASE_* properties."
                        )
                    }

                    def paisaKeystoreFile = rootProject.file(paisaStoreFile)

                    if (!paisaKeystoreFile.exists() || !paisaKeystoreFile.isFile()) {
                        throw new GradleException(
                            "Paisa production keystore does not exist: " + paisaKeystoreFile
                        )
                    }

                    storeFile = paisaKeystoreFile
                    storeType = "pkcs12"
                    storePassword = paisaStorePassword
                    keyAlias = paisaKeyAlias
                    keyPassword = paisaKeyPassword
                }
            }

            buildTypes {
                release {
                    signingConfig signingConfigs.paisaRelease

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
