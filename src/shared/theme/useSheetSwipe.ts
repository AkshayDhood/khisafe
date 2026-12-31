import { useEffect, useRef, useState } from 'react';
import { Animated, Keyboard, PanResponder, type GestureResponderHandlers } from 'react-native';

export function shouldStartSheetSwipe(dx: number, dy: number): boolean {
  return dy > 12 && dy > Math.abs(dx) * 1.5;
}

export function shouldDismissSheet(dy: number, velocityY: number): boolean {
  return dy >= 80 || (dy >= 35 && velocityY >= 1);
}

export function useSheetSwipe(onClose: () => void, visible = true) {
  const [offset] = useState(() => new Animated.Value(0));
  const [panHandlers, setPanHandlers] = useState<GestureResponderHandlers>({});
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!visible) offset.setValue(0);
  }, [offset, visible]);
  useEffect(() => {
    const responder = PanResponder.create({
      onMoveShouldSetPanResponder: (_, gesture) => shouldStartSheetSwipe(gesture.dx, gesture.dy),
      onPanResponderMove: (_, gesture) => offset.setValue(Math.max(0, gesture.dy)),
      onPanResponderRelease: (_, gesture) => {
        if (shouldDismissSheet(gesture.dy, gesture.vy)) {
          Keyboard.dismiss();
          Animated.spring(offset, { toValue: 0, useNativeDriver: true }).start();
          onCloseRef.current();
        } else {
          Animated.spring(offset, { toValue: 0, useNativeDriver: true }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(offset, { toValue: 0, useNativeDriver: true }).start();
      },
    });
    setPanHandlers(responder.panHandlers);
    return () => {
      offset.stopAnimation();
    };
  }, [offset]);
  return {
    panHandlers,
    sheetStyle: { transform: [{ translateY: offset }] },
  };
}
