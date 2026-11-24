const expoConfig = require('eslint-config-expo/flat');

module.exports = [
  ...expoConfig,
  {
    rules: {
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/immutability': 'off',
    },
  },
  {
    files: ['plugins/**/*.js', 'app.config.js'],
    languageOptions: {
      globals: { __dirname: 'readonly' },
    },
  },
];
