export const NativeModules = {
  SettingsManager: {
    settings: {},
  },
};

export const Platform = {
  OS: 'web',
};

export const StyleSheet = {
  create: <T extends object>(styles: T): T => styles,
};

export const Animated = {
  Value: class AnimatedValue {
    value: number;
    constructor(initial: number) {
      this.value = initial;
    }
    setValue(next: number) {
      this.value = next;
    }
    interpolate() {
      return this;
    }
  },
  add: (a: unknown) => a,
  event: () => () => undefined,
  View: 'Animated.View',
  spring: (value: { setValue: (v: number) => void }, config: { toValue: number }) => ({
    start: (cb?: () => void) => {
      value.setValue(config.toValue);
      cb?.();
    },
  }),
};

export const PanResponder = {
  create: (config: Record<string, unknown>) => ({
    panHandlers: config,
  }),
};

export const BackHandler = {
  addEventListener: () => ({ remove: () => undefined }),
};

export const AppRegistry = {
  registerHeadlessTask: (_taskKey: string, _taskProvider: () => unknown) => undefined,
};

export const AppState = {
  currentState: 'active',
  addEventListener: () => ({ remove: () => undefined }),
};

export default {
  NativeModules,
  Platform,
  StyleSheet,
  Animated,
  PanResponder,
  BackHandler,
  AppRegistry,
  AppState,
};
