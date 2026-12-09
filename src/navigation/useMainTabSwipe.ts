import { useEffect, useMemo, useState } from 'react';
import { Animated, PanResponder } from 'react-native';

export const MAIN_TAB_ORDER = ['home', 'reports', 'loans', 'investments'] as const;
export type MainTab = (typeof MAIN_TAB_ORDER)[number];

const MIN_SWIPE_START_DX = 18;
const HORIZONTAL_DOMINANCE_RATIO = 1.75;
const COMPLETE_DISTANCE_PX = 60;
const FLING_DISTANCE_PX = 24;
const FLING_VELOCITY_X = 0.45;
const MAX_DRAG_OFFSET_PX = 140;
const DRAG_DAMPING = 0.45;
const MAX_RAW_DRAG_PX = MAX_DRAG_OFFSET_PX / DRAG_DAMPING;
const ENTRY_SLIDE_OFFSET_PX = 24;

export function getMainTabSwipeInterpolateConfig(currentTab: MainTab): {
  inputRange: number[];
  outputRange: number[];
  entryRawOffset: (entryOffset: number) => number;
} {
  const canSwipeLeft = adjacentMainTab(currentTab, 'left') !== null;
  const canSwipeRight = adjacentMainTab(currentTab, 'right') !== null;
  const inputRange = [
    canSwipeLeft ? -MAX_RAW_DRAG_PX : -1,
    0,
    canSwipeRight ? MAX_RAW_DRAG_PX : 1,
  ];
  const outputRange = [
    canSwipeLeft ? -MAX_DRAG_OFFSET_PX : 0,
    0,
    canSwipeRight ? MAX_DRAG_OFFSET_PX : 0,
  ];
  return {
    inputRange,
    outputRange,
    entryRawOffset: (entryOffset: number) => entryOffset / DRAG_DAMPING,
  };
}

export function adjacentMainTab(currentTab: MainTab, direction: 'left' | 'right'): MainTab | null {
  const index = MAIN_TAB_ORDER.indexOf(currentTab);
  if (index === -1) return null;
  const nextIndex = direction === 'left' ? index + 1 : index - 1;
  return MAIN_TAB_ORDER[nextIndex] ?? null;
}

export function shouldStartMainTabSwipe(dx: number, dy: number, currentTab: MainTab): boolean {
  if (Math.abs(dx) <= MIN_SWIPE_START_DX) return false;
  if (Math.abs(dx) <= Math.abs(dy) * HORIZONTAL_DOMINANCE_RATIO) return false;
  const direction = dx < 0 ? 'left' : 'right';
  return adjacentMainTab(currentTab, direction) !== null;
}

export function shouldCompleteMainTabSwipe(dx: number, vx: number): boolean {
  const absDx = Math.abs(dx);
  return (
    absDx >= COMPLETE_DISTANCE_PX ||
    (absDx >= FLING_DISTANCE_PX && Math.abs(vx) >= FLING_VELOCITY_X)
  );
}

export function clampMainTabDragOffset(dx: number, currentTab: MainTab): number {
  const canSwipeLeft = adjacentMainTab(currentTab, 'left') !== null;
  const canSwipeRight = adjacentMainTab(currentTab, 'right') !== null;
  let boundedDx = dx;
  if (!canSwipeLeft && boundedDx < 0) boundedDx = 0;
  if (!canSwipeRight && boundedDx > 0) boundedDx = 0;
  const damped = boundedDx * DRAG_DAMPING;
  return Math.max(-MAX_DRAG_OFFSET_PX, Math.min(MAX_DRAG_OFFSET_PX, damped));
}

export function resolveMainTabSwipeRelease(
  dx: number,
  vx: number,
  currentTab: MainTab,
  enabled: boolean,
): { nextTab: MainTab | null; entryOffset: number } {
  if (!enabled || !shouldCompleteMainTabSwipe(dx, vx)) {
    return { nextTab: null, entryOffset: 0 };
  }
  const direction = dx < 0 ? 'left' : 'right';
  const nextTab = adjacentMainTab(currentTab, direction);
  if (!nextTab) {
    return { nextTab: null, entryOffset: 0 };
  }
  return {
    nextTab,
    entryOffset: direction === 'left' ? ENTRY_SLIDE_OFFSET_PX : -ENTRY_SLIDE_OFFSET_PX,
  };
}

export function useMainTabSwipe({
  currentTab,
  enabled,
  onSelectTab,
}: {
  currentTab: MainTab;
  enabled: boolean;
  onSelectTab: (tab: MainTab) => void;
}) {
  const [translateX] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (!enabled) {
      translateX.setValue(0);
    }
  }, [enabled, translateX]);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, gesture) =>
          enabled && shouldStartMainTabSwipe(gesture.dx, gesture.dy, currentTab),
        onPanResponderMove: (_, gesture) => {
          translateX.setValue(clampMainTabDragOffset(gesture.dx, currentTab));
        },
        onPanResponderRelease: (_, gesture) => {
          const { nextTab, entryOffset } = resolveMainTabSwipeRelease(
            gesture.dx,
            gesture.vx,
            currentTab,
            enabled,
          );
          if (nextTab) {
            onSelectTab(nextTab);
            translateX.setValue(entryOffset);
            Animated.spring(translateX, {
              toValue: 0,
              useNativeDriver: true,
              tension: 90,
              friction: 14,
            }).start();
            return;
          }
          Animated.spring(translateX, {
            toValue: 0,
            useNativeDriver: true,
          }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(translateX, {
            toValue: 0,
            useNativeDriver: true,
          }).start();
        },
      }),
    [currentTab, enabled, onSelectTab, translateX],
  );

  return {
    panHandlers: responder.panHandlers,
    swipeStyle: { transform: [{ translateX }] },
  };
}
