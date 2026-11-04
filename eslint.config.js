const expoConfig = require('eslint-config-expo/flat');

module.exports = [
  ...expoConfig,
  {
    files: ['plugins/**/*.js'],
    languageOptions: {
      globals: { __dirname: 'readonly' },
    },
  },
];
