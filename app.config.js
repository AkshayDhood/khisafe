const path = require('node:path');
const dotenv = require('dotenv');

// Load the single .env file.
// APP_ENV supplied by the npm command takes priority.
dotenv.config({
  path: path.resolve(__dirname, '.env'),
});

const APP_ENV = process.env.APP_ENV || 'development';

const APP_CONFIG = {
  development: {
    name: 'Paisa Dev',
    package: 'com.paisa.app.dev',
    scheme: 'paisa-dev',
  },
  staging: {
    name: 'Paisa Staging',
    package: 'com.paisa.app.staging',
    scheme: 'paisa-staging',
  },
  production: {
    name: 'Paisa',
    package: 'com.paisa.app',
    scheme: 'paisa',
  },
};

if (!APP_CONFIG[APP_ENV]) {
  throw new Error(`Invalid APP_ENV: ${APP_ENV}. Expected development, staging or production.`);
}

const currentConfig = APP_CONFIG[APP_ENV];

module.exports = {
  expo: {
    name: currentConfig.name,
    slug: 'paisa',
    scheme: currentConfig.scheme,
    version: '1.0.0',
    platforms: ['android'],
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'automatic',

    android: {
      package: currentConfig.package,
      adaptiveIcon: {
        backgroundColor: '#064E3B',
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
      },
      predictiveBackGestureEnabled: false,
    },

    plugins: [
      'expo-router',
      'expo-secure-store',
      'expo-sharing',
      'expo-font',
      [
        'expo-splash-screen',
        {
          image: './assets/splash-icon.png',
          imageWidth: 220,
          resizeMode: 'contain',
          backgroundColor: '#064E3B',
        },
      ],
      [
        'expo-notifications',
        {
          icon: './assets/notification-icon.png',
          color: '#064E3B',
        },
      ],
      './plugins/android/withPaisaNative',
      './plugins/android/withPaisaWidgets',
      './plugins/android/withPaisaSqlCipher',
      './plugins/android/withPaisaSecurity',
      './plugins/android/withPaisaSigning',
    ],

    extra: {
      appEnv: APP_ENV,
    },
  },
};
