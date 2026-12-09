import { describe, expect, it, jest } from '@jest/globals';
import type { GestureResponderEvent, PanResponderGestureState } from 'react-native';
import {
  adjacentMainTab,
  clampMainTabDragOffset,
  MAIN_TAB_ORDER,
  resolveMainTabSwipeRelease,
  shouldCompleteMainTabSwipe,
  shouldStartMainTabSwipe,
  useMainTabSwipe,
} from '../src/navigation/useMainTabSwipe';
import { createHookHarness } from './setup/hookTestRunner';

type MockPanHandlers = {
  onMoveShouldSetPanResponder?: (e: GestureResponderEvent, g: PanResponderGestureState) => boolean;
  onPanResponderRelease?: (e: GestureResponderEvent, g: PanResponderGestureState) => void;
};

const dummyEvent = {} as GestureResponderEvent;
const makeGesture = (
  overrides: Partial<PanResponderGestureState>,
): PanResponderGestureState =>
  ({
    stateID: 1,
    moveX: 0,
    moveY: 0,
    x0: 0,
    y0: 0,
    dx: 0,
    dy: 0,
    vx: 0,
    vy: 0,
    numberActiveTouches: 1,
    _accountsForMovesUpTo: 0,
    ...overrides,
  }) as PanResponderGestureState;

describe('Main tab horizontal swipe navigation', () => {
  it('defines the exact tab order: Home -> Reports -> Loans -> Investments', () => {
    expect(MAIN_TAB_ORDER).toEqual(['home', 'reports', 'loans', 'investments']);
    expect(adjacentMainTab('home', 'left')).toBe('reports');
    expect(adjacentMainTab('reports', 'left')).toBe('loans');
    expect(adjacentMainTab('loans', 'left')).toBe('investments');
    expect(adjacentMainTab('investments', 'left')).toBeNull();

    expect(adjacentMainTab('investments', 'right')).toBe('loans');
    expect(adjacentMainTab('loans', 'right')).toBe('reports');
    expect(adjacentMainTab('reports', 'right')).toBe('home');
    expect(adjacentMainTab('home', 'right')).toBeNull();
  });

  it('ignores vertical scrolling, small movements, and boundary swipes', () => {
    // Vertical scroll should never start horizontal tab swipe
    expect(shouldStartMainTabSwipe(10, 80, 'reports')).toBe(false);
    expect(shouldStartMainTabSwipe(30, 30, 'reports')).toBe(false);
    // Small accidental horizontal jitter
    expect(shouldStartMainTabSwipe(-12, 0, 'home')).toBe(false);
    // Boundary swipes beyond first/last tab
    expect(shouldStartMainTabSwipe(50, 0, 'home')).toBe(false);
    expect(shouldStartMainTabSwipe(-50, 0, 'investments')).toBe(false);
    // Valid horizontal swipes
    expect(shouldStartMainTabSwipe(-30, 5, 'home')).toBe(true);
    expect(shouldStartMainTabSwipe(30, 5, 'investments')).toBe(true);
  });

  it('requires sufficient distance or velocity to complete a tab switch', () => {
    expect(shouldCompleteMainTabSwipe(-60, 0)).toBe(true);
    expect(shouldCompleteMainTabSwipe(65, 0)).toBe(true);
    expect(shouldCompleteMainTabSwipe(-28, -0.5)).toBe(true);
    expect(shouldCompleteMainTabSwipe(25, 0.5)).toBe(true);
    expect(shouldCompleteMainTabSwipe(-20, -0.8)).toBe(false);
    expect(shouldCompleteMainTabSwipe(-40, -0.2)).toBe(false);
  });

  it('clamps drag offset at the first and last tab boundaries', () => {
    expect(clampMainTabDragOffset(100, 'home')).toBe(0);
    expect(clampMainTabDragOffset(-100, 'investments')).toBe(0);
    expect(clampMainTabDragOffset(-100, 'home')).toBeLessThan(0);
    expect(clampMainTabDragOffset(100, 'investments')).toBeGreaterThan(0);
  });

  it('resolves release transitions only when enabled and within bounds', () => {
    expect(resolveMainTabSwipeRelease(-90, 0, 'home', true)).toEqual({
      nextTab: 'reports',
      entryOffset: 24,
    });
    expect(resolveMainTabSwipeRelease(90, 0, 'home', true)).toEqual({
      nextTab: null,
      entryOffset: 0,
    });
    expect(resolveMainTabSwipeRelease(-90, 0, 'investments', true)).toEqual({
      nextTab: null,
      entryOffset: 0,
    });
    expect(resolveMainTabSwipeRelease(-90, 0, 'reports', false)).toEqual({
      nextTab: null,
      entryOffset: 0,
    });
  });

  it('navigates sequentially through Home -> Reports -> Loans -> Investments and back via gestures', () => {
    let currentTab: 'home' | 'reports' | 'loans' | 'investments' = 'home';
    const onSelectTab = jest.fn((next: 'home' | 'reports' | 'loans' | 'investments') => {
      currentTab = next;
    });

    const harness = createHookHarness(
      () => useMainTabSwipe({ currentTab, enabled: true, onSelectTab }),
      undefined,
    );

    const swipe = (dx: number, vx = 0) => {
      const handlers = harness.current.panHandlers as unknown as MockPanHandlers;
      expect(
        handlers.onMoveShouldSetPanResponder?.(
          dummyEvent,
          makeGesture({ dx: dx > 0 ? 25 : -25, dy: 0 }),
        ),
      ).toBe(true);
      handlers.onPanResponderRelease?.(dummyEvent, makeGesture({ dx, dy: 0, vx }));
      harness.rerender();
    };

    swipe(-90);
    expect(currentTab).toBe('reports');
    swipe(-90);
    expect(currentTab).toBe('loans');
    swipe(-90);
    expect(currentTab).toBe('investments');

    swipe(90);
    expect(currentTab).toBe('loans');
    swipe(90);
    expect(currentTab).toBe('reports');
    swipe(90);
    expect(currentTab).toBe('home');

    expect(onSelectTab).toHaveBeenCalledTimes(6);
    harness.unmount();
  });

  it('does not claim or navigate when swipe is disabled', () => {
    const onSelectTab = jest.fn();
    const harness = createHookHarness(
      () => useMainTabSwipe({ currentTab: 'reports', enabled: false, onSelectTab }),
      undefined,
    );
    const handlers = harness.current.panHandlers as unknown as MockPanHandlers;
    expect(
      handlers.onMoveShouldSetPanResponder?.(dummyEvent, makeGesture({ dx: -40, dy: 0 })),
    ).toBe(false);
    handlers.onPanResponderRelease?.(dummyEvent, makeGesture({ dx: -90, dy: 0, vx: -0.6 }));
    expect(onSelectTab).not.toHaveBeenCalled();
    harness.unmount();
  });
});
