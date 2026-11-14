import { useEffect, useMemo, useState } from 'react';
import { Animated, Keyboard, PanResponder } from 'react-native';

export function shouldStartSheetSwipe(dx: number, dy: number): boolean {
  return dy > 12 && dy > Math.abs(dx) * 1.5;
}

export function shouldDismissSheet(dy: number, velocityY: number): boolean {
  return dy >= 80 || (dy >= 35 && velocityY >= 1);
}

export function useSheetSwipe(onClose: () => void, visible = true) {
  const [offset] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!visible) offset.setValue(0);
  }, [offset, visible]);
  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) => shouldStartSheetSwipe(gesture.dx, gesture.dy),
        onPanResponderMove: (_, gesture) => offset.setValue(Math.max(0, gesture.dy)),
        onPanResponderRelease: (_, gesture) => {
          if (shouldDismissSheet(gesture.dy, gesture.vy)) {
            Keyboard.dismiss();
            onClose();
          } else {
            Animated.spring(offset, { toValue: 0, useNativeDriver: true }).start();
          }
        },
        onPanResponderTerminate: () => {
          Animated.spring(offset, { toValue: 0, useNativeDriver: true }).start();
        },
      }),
    [offset, onClose],
  );
  return {
    panHandlers: responder.panHandlers,
    sheetStyle: { transform: [{ translateY: offset }] },
  };
}
