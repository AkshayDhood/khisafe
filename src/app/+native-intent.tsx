const OAUTH_REDIRECT_PATTERN = /^com\.khisafe\.app(?:\.dev)?:\/+oauthredirect(?:[?#]|$)/;

export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  if (OAUTH_REDIRECT_PATTERN.test(path)) {
    return initial ? '/' : null;
  }
  return path;
}
