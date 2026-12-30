// Electron-free quick capture: the global shortcut, and the address of the web app's /share page,
// which is only used when the shell's own form cannot be (see capture-window.ts). Share limits
// mirror app/features/sharing/share-input.ts, and are tighter where the query string needs it.

// Shift is part of the chord: Ctrl+Alt+N is AltGr+N on some Windows layouts and types a character.
export const QUICK_CAPTURE_ACCELERATOR = 'CommandOrControl+Alt+Shift+N';
export const SHARE_PATH = '/share';
// Raw length of a link, before encoding.
export const SHARE_URL_LIMIT = 2048;
// Longest encoded link sent in the query, so that proxies and servers accept the address.
export const SHARE_VALUE_LIMIT = 5900;

// Whitespace and control characters mean the text is not a single link.
// oxlint-disable-next-line no-control-regex -- control characters are the point of this check
const NOT_A_SINGLE_URL = /[\s\x00-\x1f\x7f\\]/;

export function singleHttpUrl(
  text: string,
  limit = SHARE_URL_LIMIT,
): string | undefined {
  if (text.length === 0 || text.length > limit) return undefined;
  if (NOT_A_SINGLE_URL.test(text)) return undefined;
  const parsed = URL.parse(text);
  if (
    !parsed ||
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
  ) {
    return undefined;
  }
  // Same rule as isSafeExternalUrl: a link with user:password@ is not offered as a link.
  if (parsed.username !== '' || parsed.password !== '') return undefined;
  return parsed.href.length > limit ? undefined : parsed.href;
}

/**
 * The share page with a link to save. Text never goes into an address, because servers write
 * addresses into their logs. The empty `text` then keeps the page from bringing back the link of
 * an earlier share.
 */
export function buildQuickCaptureUrl(appOrigin: string, text: string): string {
  const url = new URL(SHARE_PATH, appOrigin);
  const link = singleHttpUrl(text.trim().toWellFormed());
  const value = link === undefined ? undefined : encodeURIComponent(link);
  url.search =
    value === undefined || value.length > SHARE_VALUE_LIMIT
      ? '?text='
      : `?url=${value}`;
  return url.href;
}

/** What a link to the share page brings along. That page prefers the link as well. */
export function sharedText(path: string): string {
  const params = URL.parse(path, 'https://app.notesploy.com')?.searchParams;
  return (
    params?.get('url') || params?.get('text') || params?.get('title') || ''
  );
}

export interface GlobalShortcutLike {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface QuickCaptureShortcutOptions {
  globalShortcut: GlobalShortcutLike;
  accelerator?: string;
  onTrigger(): void;
}

export interface QuickCaptureShortcut {
  registered: boolean;
  unregister(): void;
}

// globalShortcut.register returns false when another app owns the key combination; that is not an error.
export function registerQuickCaptureShortcut(
  options: QuickCaptureShortcutOptions,
): QuickCaptureShortcut {
  const accelerator = options.accelerator ?? QUICK_CAPTURE_ACCELERATOR;
  let registered = false;
  try {
    registered = options.globalShortcut.register(
      accelerator,
      options.onTrigger,
    );
  } catch {
    registered = false;
  }
  return {
    registered,
    unregister() {
      if (!registered) return;
      registered = false;
      options.globalShortcut.unregister(accelerator);
    },
  };
}
