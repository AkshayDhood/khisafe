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
    name: 'Khisafe Dev',
    package: 'com.khisafe.app.dev',
    scheme: 'khisafe-dev',
  },
  production: {
    name: 'Khisafe',
    package: 'com.khisafe.app',
    scheme: 'khisafe',
  },
};

if (!APP_CONFIG[APP_ENV]) {
  throw new Error(`Invalid APP_ENV: ${APP_ENV}. Expected development or production.`);
}

const currentConfig = APP_CONFIG[APP_ENV];
const googleAndroidClientId =
  APP_ENV === 'development'
    ? process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID_DEV
    : process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID_PROD;

module.exports = {
  expo: {
    name: currentConfig.name,
    slug: 'khisafe',
    scheme: currentConfig.scheme,
    version: '1.0.0',
    platforms: ['android'],
    orientation: 'portrait',
    icon: './assets/icon.png',
    userInterfaceStyle: 'automatic',

    android: {
      package: currentConfig.package,
      intentFilters: [
        {
          action: 'VIEW',
          data: [
            {
              scheme: currentConfig.package,
            },
          ],
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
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
      './plugins/android/withKhisafeNative',
      './plugins/android/withKhisafeWidgets',
      './plugins/android/withKhisafeSqlCipher',
      './plugins/android/withKhisafeSecurity',
      './plugins/android/withKhisafeSigning',
      './plugins/android/withWorkDatabaseKeepRule',
    ],

    extra: {
      appEnv: APP_ENV,
      googleOAuth: {
        androidClientId: googleAndroidClientId || null,
        webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || null,
      },
    },
  },
};
