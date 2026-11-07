const fs = require('node:fs');
const path = require('node:path');
const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');

const COMPONENTS = {
  receiver: 'widget.ExpenseWidgetProvider',
  addReceiver: 'widget.PaisaAddWidgetProvider',
  activity: 'widget.ExpenseQuickAddActivity',
};
const WIDGET_URL_SCHEME = 'paisa';

function withExpenseWidget(config) {
  const packageName = config.android && config.android.package;
  if (!packageName) {
    throw new Error('Set expo.android.package before enabling the Paisa widget.');
  }

  config = withAndroidManifest(config, (modConfig) => {
    const application = modConfig.modResults.manifest.application?.[0];
    if (!application) {
      throw new Error('Could not find the Android application manifest entry for the expense widget.');
    }

    modConfig.modResults.manifest['uses-permission'] ??= [];
    for (const permission of ['android.permission.RECEIVE_SMS', 'android.permission.POST_NOTIFICATIONS']) {
      if (!modConfig.modResults.manifest['uses-permission'].some((entry) =>
        entry.$['android:name'] === permission,
      )) {
        modConfig.modResults.manifest['uses-permission'].push({
          $: { 'android:name': permission },
        });
      }
    }

    const mainActivity = application.activity?.find((entry) =>
      [`.MainActivity`, `${packageName}.MainActivity`].includes(entry.$['android:name']),
    );
    if (!mainActivity) {
      throw new Error('Could not find the Android main activity for the Paisa widget.');
    }
    mainActivity['intent-filter'] ??= [];
    if (!mainActivity['intent-filter'].some((filter) =>
      filter.data?.some((data) => data.$['android:scheme'] === WIDGET_URL_SCHEME),
    )) {
      mainActivity['intent-filter'].push({
        action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
        category: [
          { $: { 'android:name': 'android.intent.category.DEFAULT' } },
          { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
        ],
        data: [{ $: { 'android:scheme': WIDGET_URL_SCHEME } }],
      });
    }

    const receiverName = `${packageName}.${COMPONENTS.receiver}`;
    application.receiver ??= [];
    if (!application.receiver.some((entry) => entry.$['android:name'] === receiverName)) {
      application.receiver.push({
        $: {
          'android:name': receiverName,
          'android:exported': 'true',
          'android:label': 'Paisa',
        },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }],
          },
        ],
        'meta-data': [
          {
            $: {
              'android:name': 'android.appwidget.provider',
              'android:resource': '@xml/expense_widget_info',
            },
          },
        ],
      });
    }

    const addReceiverName = `${packageName}.${COMPONENTS.addReceiver}`;
    if (!application.receiver.some((entry) => entry.$['android:name'] === addReceiverName)) {
      application.receiver.push({
        $: {
          'android:name': addReceiverName,
          'android:exported': 'true',
          'android:label': 'Paisa +',
        },
        'intent-filter': [
          {
            action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }],
          },
        ],
        'meta-data': [
          {
            $: {
              'android:name': 'android.appwidget.provider',
              'android:resource': '@xml/paisa_add_widget_info',
            },
          },
        ],
      });
    }

    const activityName = `${packageName}.${COMPONENTS.activity}`;
    application.activity ??= [];
    if (!application.activity.some((entry) => entry.$['android:name'] === activityName)) {
      application.activity.push({
        $: {
          'android:name': activityName,
          'android:exported': 'false',
          'android:excludeFromRecents': 'true',
          'android:label': 'Quick add expense',
          'android:theme': '@android:style/Theme.Material.Light.NoActionBar',
        },
      });
    }

    const smsReceiverName = `${packageName}.sms.BankSmsReceiver`;
    if (!application.receiver.some((entry) => entry.$['android:name'] === smsReceiverName)) {
      application.receiver.push({
        $: {
          'android:name': smsReceiverName,
          'android:exported': 'true',
        },
        'intent-filter': [
          {
            $: { 'android:priority': '500' },
            action: [{ $: { 'android:name': 'android.provider.Telephony.SMS_RECEIVED' } }],
          },
        ],
      });
    }
    return modConfig;
  });

  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const sourceRoot = path.join(__dirname, 'android');
      const mainRoot = path.join(modConfig.modRequest.platformProjectRoot, 'app', 'src', 'main');
      const packagePath = packageName.split('.').join(path.sep);
      const kotlinRoot = path.join(mainRoot, 'java', packagePath, 'widget');
      const resourceRoot = path.join(mainRoot, 'res');
      fs.mkdirSync(kotlinRoot, { recursive: true });

      const smsRoot = path.join(mainRoot, 'java', packagePath, 'sms');
      fs.mkdirSync(smsRoot, { recursive: true });
      for (const filename of ['BankSmsParser.kt', 'BankSmsReceiver.kt', 'PaisaSmsModule.kt', 'PaisaSmsPackage.kt']) {
        const source = fs.readFileSync(path.join(sourceRoot, 'sms', filename), 'utf8');
        fs.writeFileSync(
          path.join(smsRoot, filename),
          source.replaceAll('com.paisa.app', packageName),
          'utf8',
        );
      }

      const smsTestRoot = path.join(modConfig.modRequest.platformProjectRoot, 'app', 'src', 'test', 'java', packagePath, 'sms');
      fs.mkdirSync(smsTestRoot, { recursive: true });
      for (const filename of ['BankSmsParserTest.kt', 'BankSmsDatabasePathTest.kt', 'BankSmsNotificationTest.kt']) {
        fs.copyFileSync(
          path.join(sourceRoot, 'sms-tests', filename),
          path.join(smsTestRoot, filename),
        );
      }

      const mainApplicationPath = path.join(mainRoot, 'java', packagePath, 'MainApplication.kt');
      let mainApplication = fs.readFileSync(mainApplicationPath, 'utf8');
      if (!mainApplication.includes(`${packageName}.sms.PaisaSmsPackage`)) {
        mainApplication = mainApplication.replace(
          'import expo.modules.ExpoReactHostFactory\n',
          `import expo.modules.ExpoReactHostFactory\nimport ${packageName}.sms.PaisaSmsPackage\n`,
        );
        mainApplication = mainApplication.replace(
          'PackageList(this).packages.apply {\n',
          'PackageList(this).packages.apply {\n          add(PaisaSmsPackage())\n',
        );
      }
      fs.writeFileSync(mainApplicationPath, mainApplication, 'utf8');

      const appBuildGradlePath = path.join(modConfig.modRequest.platformProjectRoot, 'app', 'build.gradle');
      let appBuildGradle = fs.readFileSync(appBuildGradlePath, 'utf8');
      if (!appBuildGradle.includes('testImplementation("junit:junit:4.13.2")')) {
        appBuildGradle = appBuildGradle.replace(
          'implementation("com.facebook.react:react-android")\n',
          'implementation("com.facebook.react:react-android")\n    testImplementation("junit:junit:4.13.2")\n',
        );
        fs.writeFileSync(appBuildGradlePath, appBuildGradle, 'utf8');
      }

      for (const filename of ['ExpenseWidgetProvider.kt', 'PaisaAddWidgetProvider.kt', 'ExpenseQuickAddActivity.kt', 'WidgetModule.kt']) {
        const source = fs.readFileSync(path.join(sourceRoot, filename), 'utf8');
        fs.writeFileSync(
          path.join(kotlinRoot, filename),
          source.replaceAll('__PACKAGE__', packageName),
          'utf8',
        );
      }

      for (const folder of ['drawable', 'layout', 'values', 'xml']) {
        const destination = path.join(resourceRoot, folder);
        fs.mkdirSync(destination, { recursive: true });
        for (const filename of fs.readdirSync(path.join(sourceRoot, 'res', folder))) {
          fs.copyFileSync(
            path.join(sourceRoot, 'res', folder, filename),
            path.join(destination, filename),
          );
        }
      }
      return modConfig;
    },
  ]);
}

module.exports = withExpenseWidget;
