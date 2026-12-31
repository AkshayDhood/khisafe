export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

const GOOGLE_IDENTITY_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

export function googleScopesForServices(serviceScopes: readonly string[] = []): string[] {
  return [...new Set([...GOOGLE_IDENTITY_SCOPES, ...serviceScopes])];
}

export function googleDriveScopes(): string[] {
  return googleScopesForServices([GOOGLE_DRIVE_SCOPE]);
}

export function googleGmailScopes(): string[] {
  return googleScopesForServices([GOOGLE_GMAIL_READONLY_SCOPE]);
}

export function googleUnifiedScopes(): string[] {
  return googleScopesForServices([GOOGLE_DRIVE_SCOPE, GOOGLE_GMAIL_READONLY_SCOPE]);
}
