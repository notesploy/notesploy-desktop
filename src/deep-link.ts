import path from 'node:path';
import type { App } from 'electron';

export const PROTOCOL = 'notesploy-desktop';
const SCHEME = `${PROTOCOL}:`;

const MAX_URL_LENGTH = 2048;
const MAX_PATH_LENGTH = 512;
// Authorization codes are 32 random bytes, base64url-encoded without padding: 43 characters.
const AUTH_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// In-app destinations a link may open. A prefix ending in '/' needs something after it;
// the others match the path itself or a path below it. '/' alone means the app's home page.
const OPEN_PREFIXES = [
  '/library',
  '/threads/',
  '/share',
  '/settings',
  '/bookmarks',
  '/guides',
  '/ask',
  '/flashcards',
  '/follows',
];

export type DeepLink =
  | { type: 'auth'; code: string }
  | { type: 'open'; path: string };

/** C0 and C1 control characters, DEL, and the space character. */
function hasControlOrSpace(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * Same-app path (no query) that a notesploy-desktop://open link may name. Callers split off the
 * query first (see normalizeOpenPath), so a '?' here is refused.
 */
export function isAllowedAppPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_PATH_LENGTH) return false;
  // A single leading slash: no protocol-relative '//host', no scheme, no backslash.
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  // No whitespace, control characters, backslashes, query, fragment, or encoded dots and separators.
  if (hasControlOrSpace(value) || /[\\#?]/.test(value)) return false;
  if (/%(2e|2f|5c)/i.test(value)) return false;
  if (value.split('/').some((part) => part === '.' || part === '..')) {
    return false;
  }
  if (value === '/') return true;
  return OPEN_PREFIXES.some((prefix) =>
    prefix.endsWith('/')
      ? value.startsWith(prefix) && value.length > prefix.length
      : value === prefix || value.startsWith(`${prefix}/`),
  );
}

// The only query parameters an open link may keep, per destination. Every other parameter, and
// every query on any other destination, is dropped.
const OPEN_QUERY_PARAMS: ReadonlyMap<string, readonly string[]> = new Map([
  ['/share', ['url', 'text', 'title']],
  // The browser comes back here after a payment (section=plan&upgraded=1).
  ['/settings', ['section', 'upgraded']],
]);

/**
 * Turns the value of an open link's path parameter into the in-app path to load: a checked path
 * plus the allowed query parameters. Returns null when the path itself is not allowed.
 */
export function normalizeOpenPath(raw: string): string | null {
  if (raw.length > MAX_PATH_LENGTH) return null;
  const cut = raw.indexOf('?');
  const pathname = cut === -1 ? raw : raw.slice(0, cut);
  if (!isAllowedAppPath(pathname)) return null;
  const keep = OPEN_QUERY_PARAMS.get(pathname);
  if (!keep || cut === -1) return pathname;
  const incoming = new URLSearchParams(raw.slice(cut + 1));
  const kept = new URLSearchParams();
  for (const key of keep) {
    const value = incoming.get(key);
    if (value !== null) kept.set(key, value);
  }
  const query = kept.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/** Reads a notesploy-desktop:// link. Anything unexpected returns null. */
export function parseDeepLink(raw: unknown): DeepLink | null {
  if (
    typeof raw !== 'string' ||
    raw.length > MAX_URL_LENGTH ||
    !raw.startsWith(SCHEME)
  ) {
    return null;
  }
  const url = URL.parse(raw);
  if (
    url === null ||
    url.protocol !== SCHEME ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== '' ||
    (url.pathname !== '' && url.pathname !== '/')
  ) {
    return null;
  }

  if (url.hostname === 'auth') {
    const codes = url.searchParams.getAll('code');
    return codes.length === 1 && AUTH_CODE_PATTERN.test(codes[0])
      ? { type: 'auth', code: codes[0] }
      : null;
  }
  if (url.hostname === 'open') {
    const paths = url.searchParams.getAll('path');
    if (paths.length !== 1) return null;
    const path = normalizeOpenPath(paths[0]);
    return path === null ? null : { type: 'open', path };
  }
  return null;
}

/** Windows and Linux pass the link on the command line (first launch and second instance). */
export function findDeepLinkInArgv(argv: readonly string[]): DeepLink | null {
  for (const arg of argv) {
    const link = parseDeepLink(arg);
    if (link) return link;
  }
  return null;
}

export interface SingleInstanceOptions {
  app: Pick<App, 'requestSingleInstanceLock' | 'on'>;
  onSecondInstance(argv: string[]): void;
  onOpenUrl(url: string): void;
}

/**
 * Takes the single-instance lock. Returns false when another copy already holds it: the caller
 * should quit. Otherwise a second launch passes its argv to the running copy, and macOS
 * 'open-url' events (which arrive without a second process) are handed over too.
 */
export function setupSingleInstance({
  app,
  onSecondInstance,
  onOpenUrl,
}: SingleInstanceOptions): boolean {
  if (!app.requestSingleInstanceLock()) return false;
  app.on('second-instance', (_event, argv) => onSecondInstance(argv));
  app.on('open-url', (event, url) => {
    event.preventDefault();
    onOpenUrl(url);
  });
  return true;
}

export interface RegisterProtocolOptions {
  app: Pick<App, 'setAsDefaultProtocolClient'>;
  isPackaged: boolean;
  execPath: string;
  argv: readonly string[];
  platform?: NodeJS.Platform;
}

/**
 * Makes Notesploy the handler for notesploy-desktop:// links. In development on Windows the
 * Electron binary must be launched with the app's entry script, so both are passed along.
 */
export function registerProtocol({
  app,
  isPackaged,
  execPath,
  argv,
  platform = process.platform,
}: RegisterProtocolOptions): boolean {
  if (!isPackaged && platform === 'win32' && argv[1]) {
    return app.setAsDefaultProtocolClient(PROTOCOL, execPath, [
      path.resolve(argv[1]),
    ]);
  }
  return app.setAsDefaultProtocolClient(PROTOCOL);
}
