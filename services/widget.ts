import { NativeModules, Platform } from 'react-native';
import { requireNativeModule } from 'expo-modules-core';

type WidgetModule = {
  notifyDataChanged: () => void;
};

function getWidgetModule(): WidgetModule | null {
  if (Platform.OS !== 'android') {
    return null;
  }
  try {
    return requireNativeModule<WidgetModule>('ExpenseWidget');
  } catch {
    const fallback = NativeModules.ExpenseWidget as WidgetModule | undefined;
    return fallback ?? null;
  }
}

export function notifyWidgetDataChanged(): void {
  try {
    getWidgetModule()?.notifyDataChanged();
  } catch {
    // Widget module is only present in a development/production Android build.
  }
}
