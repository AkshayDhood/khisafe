import { NativeModules } from 'react-native';

export function refreshWidgetAfterCommit(): void {
  const widgetModule = NativeModules?.WidgetModule as { refreshWidget?: () => unknown } | undefined;
  const refreshWidget = widgetModule?.refreshWidget;
  if (typeof refreshWidget !== 'function') {
    return;
  }

  try {
    const maybePromise = refreshWidget.call(widgetModule) as
      | { catch?: (onRejected: () => void) => unknown }
      | undefined;
    if (typeof maybePromise?.catch === 'function') {
      maybePromise.catch(() => undefined);
    }
  } catch {
    // Widget refresh is best-effort after commit and must never fail callers.
  }
}
