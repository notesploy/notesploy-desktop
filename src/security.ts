// Loopback hosts as URL.hostname reports them (IPv6 keeps its brackets).
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

// Schemes that run script, read local data, or open another program. Mirrors the server's
// redirect rules (notesploy-api/src/oauth/redirect.ts) so the shell never follows a redirect
// the server would have refused to store.
const FORBIDDEN_SCHEMES = new Set([
  'javascript:',
  'data:',
  'file:',
  'vbscript:',
  'about:',
  'blob:',
  'ws:',
  'wss:',
  'ftp:',
]);
const FORBIDDEN_SCHEME_NAMES = new Set([
  'shell',
  'res',
  'mk',
  'its',
  'hcp',
  'help',
  'jar',
  'intent',
  'chrome',
  'chrome-extension',
  'moz-extension',
  'view-source',
  'mailto',
  'tel',
  'sms',
]);
const FORBIDDEN_SCHEME_PREFIXES = ['ms-', 'search', 'notesploy'];

export function isAllowedOrigin(url: string, appOrigin: string): boolean {
  const parsed = URL.parse(url);
  return (
    parsed !== null &&
    (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
    parsed.origin === appOrigin
  );
}

/** C0 and C1 control characters, DEL, and the space character. */
function hasControlOrSpace(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function hasNoCredentials(url: URL): boolean {
  return url.username === '' && url.password === '';
}

/**
 * Links a note's source or the user clicks in the page. https and plain http open in the
 * default browser; mailto opens the mail client. No credentials in the URL, and no other scheme.
 */
export function isSafeExternalUrl(url: string): boolean {
  const parsed = URL.parse(url);
  if (parsed === null) return false;
  if (parsed.protocol === 'mailto:') return true;
  return (
    (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
    parsed.hostname !== '' &&
    hasNoCredentials(parsed)
  );
}

/** http on the local machine only: 127.0.0.1, localhost or [::1], any port. */
export function isLoopbackHttpUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return (
    parsed !== null &&
    parsed.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(parsed.hostname) &&
    hasNoCredentials(parsed)
  );
}

/**
 * Where the OAuth consent page (app route /oauth/consent) may send the browser after the user
 * decides. The server only stores redirect URIs that pass the same rules, so this allows:
 * - https://<any host> (web clients),
 * - http://127.0.0.1, http://localhost or http://[::1] on any port (desktop clients, RFC 8252),
 * - a private-use app scheme such as cursor://callback (native clients), unless the scheme is one
 *   that can run script, read files, open OS handlers, or belongs to Notesploy itself.
 * URIs with credentials, a fragment, spaces, control characters or backslashes are refused.
 * Redirects are followed in the browser through shell.openExternal, never inside the window.
 */
export function isAllowedConsentRedirect(url: string): boolean {
  if (url.length === 0 || url.length > 2048) return false;
  // Same character rule as the server: what is checked is what a browser would follow.
  if (hasControlOrSpace(url) || url.includes('\\') || url.includes('#')) {
    return false;
  }
  const parsed = URL.parse(url);
  if (parsed === null || !hasNoCredentials(parsed) || parsed.hash !== '') {
    return false;
  }
  if (parsed.protocol === 'https:') return parsed.hostname !== '';
  if (parsed.protocol === 'http:') return LOOPBACK_HOSTS.has(parsed.hostname);

  const scheme = parsed.protocol.slice(0, -1).toLowerCase();
  if (FORBIDDEN_SCHEMES.has(parsed.protocol)) return false;
  if (FORBIDDEN_SCHEME_NAMES.has(scheme)) return false;
  return !FORBIDDEN_SCHEME_PREFIXES.some((prefix) => scheme.startsWith(prefix));
}

export interface FrameNavigationEventLike {
  url: string;
  isMainFrame: boolean;
  preventDefault(): void;
}

/**
 * For 'will-frame-navigate'. Iframes inside the window may only move to the app origin (or
 * about:blank, which has no content of its own). Main-frame navigations are left to the
 * will-navigate guard, so this returns true for them. Returns whether the navigation may go on.
 */
export function guardFrameNavigation(
  event: FrameNavigationEventLike,
  appOrigin: string,
): boolean {
  if (event.isMainFrame) return true;
  if (event.url === 'about:blank' || isAllowedOrigin(event.url, appOrigin)) {
    return true;
  }
  event.preventDefault();
  return false;
}
