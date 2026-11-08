module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testMatch: ["<rootDir>/tests/**/*.test.ts"],
  moduleNameMapper: {
    "^expo-crypto$": "<rootDir>/tests/mocks/expoCrypto.ts",
    "^react-native$": "<rootDir>/tests/mocks/reactNative.ts",
  },
};
