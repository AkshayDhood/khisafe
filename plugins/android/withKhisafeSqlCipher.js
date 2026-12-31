const fs = require("node:fs");
const path = require("node:path");
const { withAppBuildGradle, withDangerousMod } = require("@expo/config-plugins");

const KNOWN_PACKAGES = [
  "com.khisafe.app",
  "com.khisafe.app.dev",
];

function cleanStaleDatabaseSources(platformProjectRoot) {
  for (const knownPackage of KNOWN_PACKAGES) {
    const knownPackagePath = knownPackage.replace(/\./g, path.sep);
    fs.rmSync(
      path.join(platformProjectRoot, "app", "src", "main", "java", knownPackagePath, "database"),
      { recursive: true, force: true },
    );
    fs.rmSync(
      path.join(
        platformProjectRoot,
        "app",
        "src",
        "androidTest",
        "java",
        knownPackagePath,
        "database",
      ),
      { recursive: true, force: true },
    );
  }
}

const SQLCIPHER_DEPENDENCIES = [
  "implementation 'net.zetetic:sqlcipher-android:4.20.0@aar'",
  "implementation 'androidx.sqlite:sqlite:2.7.0'",
];

const ANDROID_TEST_DEPENDENCIES = [
  "androidTestImplementation 'androidx.test:runner:1.6.2'",
  "androidTestImplementation 'androidx.test.ext:junit:1.2.1'",
];

function withKhisafeSqlCipher(config) {
  const packageName = config.android && config.android.package;
  if (!packageName) {
    throw new Error("Set expo.android.package before enabling Khisafe SQLCipher.");
  }

  config = withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    for (const dependency of [...SQLCIPHER_DEPENDENCIES, ...ANDROID_TEST_DEPENDENCIES]) {
      if (!contents.includes(dependency)) {
        contents = contents.replace(
          "dependencies {\n",
          `dependencies {\n    ${dependency}\n`,
        );
      }
    }

    if (!contents.includes('testInstrumentationRunner "androidx.test.runner.AndroidJUnitRunner"')) {
      const targetSdkLine = "targetSdkVersion rootProject.ext.targetSdkVersion\n";
      if (!contents.includes(targetSdkLine)) {
        throw new Error("Khisafe SQLCipher: could not locate Android defaultConfig targetSdkVersion.");
      }
      contents = contents.replace(
        targetSdkLine,
        `${targetSdkLine}        testInstrumentationRunner "androidx.test.runner.AndroidJUnitRunner"\n`,
      );
    }
    modConfig.modResults.contents = contents;
    return modConfig;
  });

  config = withDangerousMod(config, [
    "android",
    async (modConfig) => {
      cleanStaleDatabaseSources(modConfig.modRequest.platformProjectRoot);

      const sourceRoot = path.join(__dirname, "native", "database");
      const packagePath = packageName.replace(/\./g, path.sep);
      const mainRoot = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "java",
        packagePath,
        "database",
      );
      copyKotlinTree(sourceRoot, mainRoot, packageName);

      const testSourceRoot = path.join(__dirname, "native", "database-tests");
      const testDestinationRoot = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "androidTest",
        "java",
        packagePath,
        "database",
      );
      copyKotlinTree(testSourceRoot, testDestinationRoot, packageName);

      registerPackage(
        path.join(
          modConfig.modRequest.platformProjectRoot,
          "app",
          "src",
          "main",
          "java",
          packagePath,
          "MainApplication.kt",
        ),
        packageName,
      );
      return modConfig;
    },
  ]);
  return config;
}

function copyKotlinTree(sourceRoot, destinationRoot, packageName) {
  if (!fs.existsSync(sourceRoot)) {
    throw new Error(`Khisafe SQLCipher: native source directory is missing: ${sourceRoot}`);
  }
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    const source = path.join(sourceRoot, entry.name);
    const destination = path.join(destinationRoot, entry.name);
    if (entry.isDirectory()) {
      copyKotlinTree(source, destination, packageName);
    } else if (entry.isFile() && entry.name.endsWith(".kt")) {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(
        destination,
        fs.readFileSync(source, "utf8").replaceAll("__PACKAGE__", packageName),
        "utf8",
      );
    }
  }
}

function registerPackage(mainApplicationPath, packageName) {
  if (!fs.existsSync(mainApplicationPath)) {
    throw new Error(`Khisafe SQLCipher: MainApplication.kt not found: ${mainApplicationPath}`);
  }
  let contents = fs.readFileSync(mainApplicationPath, "utf8");
  const importLine = `import ${packageName}.database.module.KhisafeSqlCipherDatabasePackage`;
  if (!contents.includes(importLine)) {
    contents = contents.replace(
      "import expo.modules.ExpoReactHostFactory\n",
      `import expo.modules.ExpoReactHostFactory\n${importLine}\n`,
    );
  }
  if (!contents.includes("add(KhisafeSqlCipherDatabasePackage())")) {
    const registrationPoint = "PackageList(this).packages.apply {\n";
    if (!contents.includes(registrationPoint)) {
      throw new Error("Khisafe SQLCipher: could not locate the native package registration point.");
    }
    contents = contents.replace(
      registrationPoint,
      `${registrationPoint}          add(KhisafeSqlCipherDatabasePackage())\n`,
    );
  }
  fs.writeFileSync(mainApplicationPath, contents, "utf8");
}

module.exports = withKhisafeSqlCipher;
