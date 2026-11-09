export const NativeModules = {
  SettingsManager: {
    settings: {},
  },
};

export const StyleSheet = {
  create: <T extends object>(styles: T): T => styles,
};

export default {
  NativeModules,
  StyleSheet,
};
