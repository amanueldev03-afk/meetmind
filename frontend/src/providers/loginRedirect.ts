const postLoginRedirectKey = 'postLoginRedirect';
const meetingJoinPathPattern = /^\/meetings\/[^/?#]+\/join(?:\?[^#]*)?$/;

function isSafeRedirectPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\');
}

export function savePostLoginRedirect(path: string): void {
  if (meetingJoinPathPattern.test(path)) {
    localStorage.setItem(postLoginRedirectKey, path);
  } else if (isSafeRedirectPath(path)) {
    localStorage.removeItem(postLoginRedirectKey);
  }
}

export function getPostLoginRedirect(candidate?: string | null): string | null {
  if (candidate && isSafeRedirectPath(candidate)) {
    if (!meetingJoinPathPattern.test(candidate)) {
      localStorage.removeItem(postLoginRedirectKey);
    }
    return candidate;
  }

  const storedRedirect = localStorage.getItem(postLoginRedirectKey);
  return storedRedirect && meetingJoinPathPattern.test(storedRedirect) ? storedRedirect : null;
}

export function consumePostLoginRedirect(candidate?: string | null): string | null {
  const redirect = getPostLoginRedirect(candidate);
  localStorage.removeItem(postLoginRedirectKey);
  return redirect;
}
