const expoConfig = require('eslint-config-expo/flat');

module.exports = [
  ...expoConfig,
  {
    files: ['plugins/**/*.js', 'app.config.js'],
    languageOptions: {
      globals: { __dirname: 'readonly' },
    },
  },
];
