const postLoginRedirectKey = 'postLoginRedirect';
const meetingJoinPathPattern = /^\/meetings\/[^/?#]+\/join(?:\?[^#]*)?$/;

export function savePostLoginRedirect(path: string): void {
  if (meetingJoinPathPattern.test(path)) {
    localStorage.setItem(postLoginRedirectKey, path);
  }
}

export function getPostLoginRedirect(candidate?: string | null): string | null {
  if (candidate && meetingJoinPathPattern.test(candidate)) {
    return candidate;
  }

  const storedRedirect = localStorage.getItem(postLoginRedirectKey);
  return storedRedirect && meetingJoinPathPattern.test(storedRedirect) ? storedRedirect : null;
}

export function consumePostLoginRedirect(candidate?: string | null): string | null {
  const redirect = getPostLoginRedirect(candidate) ?? getPostLoginRedirect();
  localStorage.removeItem(postLoginRedirectKey);
  return redirect;
}
