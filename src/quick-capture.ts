// Electron-free quick capture: builds the web app's /share URL from the clipboard and
// registers the global shortcut. Share limits mirror app/features/sharing/share-input.ts, and
// are tighter where the query string needs it.

// Shift is part of the chord: Ctrl+Alt+N is AltGr+N on some Windows layouts and types a character.
export const QUICK_CAPTURE_ACCELERATOR = 'CommandOrControl+Alt+Shift+N';
export const SHARE_PATH = '/share';
// Raw length of a link, before encoding.
export const SHARE_URL_LIMIT = 2048;
// Longest encoded value (a link or text) sent in the query. With '?url=' or '?text=' in front, the
// whole query stays under about 6000 characters, which proxies and servers accept.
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
  if (parsed.href.length > limit) return undefined;
  if (
    limit === SHARE_URL_LIMIT &&
    encodeURIComponent(parsed.href).length > SHARE_VALUE_LIMIT
  ) {
    return undefined;
  }
  return parsed.href;
}

// Lone surrogates make encodeURIComponent throw, so they are replaced first.
function wellFormed(text: string): string {
  return text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '\uFFFD',
  );
}

function capWellFormed(text: string): string {
  let capped = '';
  let encodedLength = 0;
  for (const char of text) {
    const size = encodeURIComponent(char).length;
    if (encodedLength + size > SHARE_VALUE_LIMIT) break;
    capped += char;
    encodedLength += size;
  }
  return capped;
}

// Keeps the longest prefix whose encoded length fits SHARE_VALUE_LIMIT. The cut is made on a
// code point boundary, so a surrogate pair or a multi-byte character is never split.
export function capTextForShare(text: string): string {
  // Every code point encodes to at least one character, so keeping one extra UTF-16 code unit
  // preserves any surrogate pair that starts within the limit without scanning the full input.
  const prefix =
    text.length > SHARE_VALUE_LIMIT + 1
      ? text.slice(0, SHARE_VALUE_LIMIT + 1)
      : text;
  return capWellFormed(wellFormed(prefix));
}

export function buildQuickCaptureUrl(
  appOrigin: string,
  clipboardText: string,
): string {
  const base = new URL(SHARE_PATH, appOrigin);
  const trimmed = clipboardText.trim();
  if (trimmed.length === 0) return base.href;
  if (trimmed.length <= SHARE_URL_LIMIT) {
    const text = wellFormed(trimmed);
    const link = singleHttpUrl(text);
    if (link) {
      base.search = `?url=${encodeURIComponent(link)}`;
      return base.href;
    }
    base.search = `?text=${encodeURIComponent(capWellFormed(text))}`;
    return base.href;
  }
  base.search = `?text=${encodeURIComponent(capTextForShare(trimmed))}`;
  return base.href;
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
