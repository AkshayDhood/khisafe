import { describe, expect, it } from '@jest/globals';
import { googleDriveScopes } from '../src/core/google/googlePermissions';

describe('Google Drive OAuth permissions', () => {
  it('requests per-file Drive access and identity scopes without Gmail or full-Drive access', () => {
    expect(googleDriveScopes()).toEqual([
      'openid',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/drive.file',
    ]);
  });
});
