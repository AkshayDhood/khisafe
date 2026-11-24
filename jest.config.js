module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup/setupVaultTests.ts'],
  moduleNameMapper: {
    '^expo-crypto$': '<rootDir>/tests/mocks/expoCrypto.ts',
    '^react-native$': '<rootDir>/tests/mocks/reactNative.ts',
  },
};
