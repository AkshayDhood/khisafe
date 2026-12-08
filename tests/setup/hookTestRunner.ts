import React from 'react';

export function createHookHarness<P, R>(hook: (props: P) => R, initialProps: P) {
  let currentProps = initialProps;
  let result: R;
  let hookIndex = 0;
  let unmounted = false;
  let updatesAfterUnmount = 0;
  const states: unknown[] = [];
  const refs: { current: unknown }[] = [];
  const effectCleanups: Map<number, (() => void) | void> = new Map();
  const effectDepsMap: Map<number, unknown[] | undefined> = new Map();
  const pendingEffects: { index: number; fn: () => (() => void) | void }[] = [];
  const useTestEffect = (effect: () => (() => void) | void, deps?: unknown[]) => {
    const idx = hookIndex++;
    const prevDeps = effectDepsMap.get(idx);
    const hasChanged = !prevDeps || !deps || deps.some((dep, i) => !Object.is(dep, prevDeps[i]));
    if (hasChanged) {
      effectDepsMap.set(idx, deps);
      pendingEffects.push({ index: idx, fn: effect });
    }
  };

  const dispatcher = {
    useState: <T>(initial: T | (() => T)): [T, (val: T | ((prev: T) => T)) => void] => {
      const idx = hookIndex++;
      if (!(idx in states)) {
        states[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        if (unmounted) updatesAfterUnmount += 1;
        states[idx] =
          typeof next === 'function' ? (next as (prev: T) => T)(states[idx] as T) : next;
      };
      return [states[idx] as T, setState];
    },
    useRef: <T>(initial: T): { current: T } => {
      const idx = hookIndex++;
      if (!(idx in refs)) {
        refs[idx] = { current: initial };
      }
      return refs[idx] as { current: T };
    },
    useCallback: <T extends (...args: never[]) => unknown>(callback: T, _deps?: unknown[]): T =>
      callback,
    useMemo: <T>(factory: () => T, _deps?: unknown[]): T => factory(),
    useContext: <T>(ctx: React.Context<T>): T =>
      (ctx as unknown as { _currentValue: T })._currentValue,
    useEffect: useTestEffect,
    useLayoutEffect: useTestEffect,
  };

  const render = (newProps?: P): R => {
    if (newProps !== undefined) {
      currentProps = newProps;
    }
    hookIndex = 0;
    const internals = (React as unknown as Record<string, { H: unknown }>)
      .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const prevDispatcher = internals.H;
    internals.H = dispatcher;
    try {
      result = hook(currentProps);
    } finally {
      internals.H = prevDispatcher;
    }

    const effectsToRun = [...pendingEffects];
    pendingEffects.length = 0;
    for (const item of effectsToRun) {
      const prevCleanup = effectCleanups.get(item.index);
      if (typeof prevCleanup === 'function') {
        prevCleanup();
      }
      const cleanup = item.fn();
      effectCleanups.set(item.index, cleanup);
    }
    return result;
  };

  const unmount = () => {
    unmounted = true;
    for (const cleanup of effectCleanups.values()) {
      if (typeof cleanup === 'function') {
        cleanup();
      }
    }
    effectCleanups.clear();
  };

  result = render(initialProps);

  return {
    get current() {
      return result;
    },
    get updatesAfterUnmount() {
      return updatesAfterUnmount;
    },
    get refs() {
      return refs;
    },
    rerender: (props?: P) => render(props),
    unmount,
  };
}
