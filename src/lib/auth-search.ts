import { useLocation } from './use-location';

export interface AuthPageParams {
  next: string;
  error: string | null;
  notice: string | null;
}

/** Reads `next`, `error` and `notice` from the current URL (reactive to navigation). */
export function useAuthParams(): AuthPageParams {
  const search = useLocation();
  const params = new URLSearchParams(search);
  return {
    next: params.get('next') ?? '',
    error: params.get('error'),
    notice: params.get('notice'),
  };
}

const ERROR_MESSAGES: Record<string, string> = {
  'link-invalid': 'That link is invalid or has expired. Request a new one and try again.',
  'oauth': 'We couldn’t finish signing you in with that provider. Please try again.',
  'missing-code': 'That link is missing its sign-in code. Request a new one and try again.',
  'access_denied': 'Sign-in was cancelled. You can try again whenever you’re ready.',
  'auth': 'We couldn’t sign you in. Please try again.',
};

const NOTICE_MESSAGES: Record<string, string> = {
  'password-updated': 'Your password has been updated. You can sign in with it now.',
  'signed-out': 'You’ve been signed out.',
  'check-email': 'Check your inbox for a link to finish signing in.',
  'link-expired': 'That password reset link has expired. Request a new one below.',
  'email-verified': 'Your email is verified. Welcome to TOGETHER.',
  'account-deleted': 'Your account and everything in it has been permanently deleted.',
};

export function errorParamMessage(error: string | null): string | null {
  if (!error) return null;
  return ERROR_MESSAGES[error] ?? ERROR_MESSAGES.auth ?? null;
}

export function noticeParamMessage(notice: string | null): string | null {
  if (!notice) return null;
  return NOTICE_MESSAGES[notice] ?? null;
}
