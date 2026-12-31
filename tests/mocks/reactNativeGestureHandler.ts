import type { ReactNode } from 'react';

export const State = {
  UNDETERMINED: 0,
  FAILED: 1,
  BEGAN: 2,
  CANCELLED: 3,
  ACTIVE: 4,
  END: 5,
};

export function GestureHandlerRootView({ children }: { children?: ReactNode }) {
  return children ?? null;
}

export function PanGestureHandler({ children }: { children?: ReactNode }) {
  return children ?? null;
}
