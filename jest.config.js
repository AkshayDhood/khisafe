module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup/setupVaultTests.ts'],
  // Coverage is never collected automatically so normal test runs produce zero report artifacts.
  collectCoverage: false,
  moduleNameMapper: {
    '^expo-crypto$': '<rootDir>/tests/mocks/expoCrypto.ts',
    '^expo-auth-session/providers/google$': '<rootDir>/tests/mocks/expoGoogleAuthProvider.ts',
    '^expo-auth-session$': '<rootDir>/tests/mocks/expoAuthSession.ts',
    '^expo-file-system$': '<rootDir>/tests/mocks/expoFileSystem.ts',
    '^expo-notifications$': '<rootDir>/tests/mocks/expoNotifications.ts',
    '^expo-secure-store$': '<rootDir>/tests/mocks/expoSecureStore.ts',
    '^expo-splash-screen$': '<rootDir>/tests/mocks/expoSplashScreen.ts',
    '^react-native-gesture-handler$': '<rootDir>/tests/mocks/reactNativeGestureHandler.ts',
    '^react-native-safe-area-context$': '<rootDir>/tests/mocks/reactNativeSafeAreaContext.ts',
    '^react-native$': '<rootDir>/tests/mocks/reactNative.ts',
  },
};
