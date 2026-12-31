import { jest } from '@jest/globals';
import type * as AuthSession from 'expo-auth-session';

export const refreshAsync = jest.fn(
  async (
    ..._args: Parameters<typeof AuthSession.refreshAsync>
  ): Promise<Awaited<ReturnType<typeof AuthSession.refreshAsync>>> => {
    throw new Error('AuthSession.refreshAsync is not available in Jest tests.');
  },
);
