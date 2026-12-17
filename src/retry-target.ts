import { isAllowedOrigin } from './security';

// The login page shows a calm retry message when a browser sign-in did not finish.
const SIGN_IN_RETRY_PARAM = 'desktop_sign_in';

export function isSignInRetryUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return (
    parsed !== null && parsed.searchParams.get(SIGN_IN_RETRY_PARAM) === 'retry'
  );
}

/**
 * Remembers the sign-in retry page while it is the current navigation, so the offline page's
 * Try again and its timed retry return to that page rather than the home page. The retry page
 * stops being the target once it loads, and any other page the window loads replaces it.
 */
export function createSignInRetryTarget() {
  let target: string | undefined;
  return {
    /** Called for every URL the main window is asked to load. */
    remember(url: string): void {
      target = isSignInRetryUrl(url) ? url : undefined;
    },
    /** Called when the window finishes a page. Only app-origin pages count. */
    pageLoaded(url: string, appOrigin: string): void {
      if (isAllowedOrigin(url, appOrigin)) target = undefined;
    },
    /** The retry page to return to, or undefined when no sign-in retry is pending. */
    current(): string | undefined {
      return target;
    },
  };
}
