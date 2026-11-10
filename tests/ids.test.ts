import { describe, expect, it } from '@jest/globals';

import { createId } from '../src/shared/utils/ids';

describe('createId', () => {
  it('returns a UUIDv4', () => {
    expect(createId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('returns a unique ID for each call', () => {
    expect(createId()).not.toBe(createId());
  });
});
