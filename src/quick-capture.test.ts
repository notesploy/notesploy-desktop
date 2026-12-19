import { describe, expect, it, vi } from 'vitest';
import {
  buildQuickCaptureUrl,
  capTextForShare,
  QUICK_CAPTURE_ACCELERATOR,
  registerQuickCaptureShortcut,
  SHARE_VALUE_LIMIT,
  SHARE_URL_LIMIT,
  singleHttpUrl,
} from './quick-capture';

const ORIGIN = 'https://app.notesploy.com';

function params(url: string) {
  return new URL(url).searchParams;
}

describe('buildQuickCaptureUrl', () => {
  it('sends a single https link as the url parameter', () => {
    const built = buildQuickCaptureUrl(
      ORIGIN,
      '  https://example.com/a?b=c&d=e  ',
    );
    expect(built.startsWith(`${ORIGIN}/share?`)).toBe(true);
    expect(params(built).get('url')).toBe('https://example.com/a?b=c&d=e');
    expect(params(built).has('text')).toBe(false);
  });

  it('accepts a single http link', () => {
    const built = buildQuickCaptureUrl(ORIGIN, 'http://example.com/page');
    expect(params(built).get('url')).toBe('http://example.com/page');
  });

  it('sends plain text as the text parameter', () => {
    const built = buildQuickCaptureUrl(ORIGIN, '  a note about tea  ');
    expect(built).toBe(`${ORIGIN}/share?text=a%20note%20about%20tea`);
  });

  it('sends text that contains a link and other words as text', () => {
    const built = buildQuickCaptureUrl(
      ORIGIN,
      'read this https://example.com later',
    );
    expect(params(built).get('text')).toBe(
      'read this https://example.com later',
    );
    expect(params(built).has('url')).toBe(false);
  });

  it('opens the bare share route for empty or whitespace-only clipboards', () => {
    expect(buildQuickCaptureUrl(ORIGIN, '')).toBe(`${ORIGIN}/share`);
    expect(buildQuickCaptureUrl(ORIGIN, ' \n\t ')).toBe(`${ORIGIN}/share`);
  });

  it('never passes javascript:, data: or file: text as a link', () => {
    for (const value of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///C:/Users/secret.txt',
    ]) {
      const built = buildQuickCaptureUrl(ORIGIN, value);
      expect(params(built).has('url')).toBe(false);
      expect(params(built).get('text')).toBe(value);
    }
  });

  it('caps long text so the encoded query stays under 6000 characters', () => {
    const built = buildQuickCaptureUrl(ORIGIN, 'x'.repeat(20_000));
    expect(new URL(built).search.length).toBeLessThanOrEqual(6000);
    expect(params(built).get('text')).toHaveLength(SHARE_VALUE_LIMIT);
  });

  it('caps multi-byte text by its encoded size, on a character boundary', () => {
    // Each CJK character encodes to 9 characters, so far fewer characters fit.
    const built = buildQuickCaptureUrl(ORIGIN, '漢'.repeat(5_000));
    const search = new URL(built).search;
    expect(search.length).toBeLessThanOrEqual(6000);
    const text = params(built).get('text') ?? '';
    expect(text).toBe('漢'.repeat(text.length));
    expect(text.length).toBe(Math.floor(SHARE_VALUE_LIMIT / 9));
  });

  it('treats an over-long link as text rather than a url', () => {
    const long = `https://example.com/${'a'.repeat(SHARE_URL_LIMIT)}`;
    const built = buildQuickCaptureUrl(ORIGIN, long);
    expect(params(built).has('url')).toBe(false);
    expect(params(built).get('text')).toBe(long);
  });

  it('does not throw on lone surrogates from the clipboard', () => {
    const built = buildQuickCaptureUrl(ORIGIN, 'bad \uD800 text');
    expect(params(built).get('text')).toBe('bad \uFFFD text');
  });

  it('keeps the origin of the configured app', () => {
    const built = buildQuickCaptureUrl(
      'https://staging.notesploy.test',
      'https://example.com',
    );
    expect(new URL(built).origin).toBe('https://staging.notesploy.test');
  });
});

describe('singleHttpUrl', () => {
  it('rejects text with spaces, control characters or backslashes', () => {
    expect(singleHttpUrl('https://example.com/a b')).toBeUndefined();
    expect(singleHttpUrl('https://example.com/\nx')).toBeUndefined();
    expect(singleHttpUrl('https://example.com\\x')).toBeUndefined();
  });

  it('rejects non-web protocols and invalid URLs', () => {
    expect(singleHttpUrl('mailto:a@example.com')).toBeUndefined();
    expect(singleHttpUrl('ftp://example.com')).toBeUndefined();
    expect(singleHttpUrl('not a url')).toBeUndefined();
    expect(singleHttpUrl('')).toBeUndefined();
  });

  it('returns the normalised href for a valid link', () => {
    expect(singleHttpUrl('HTTPS://Example.com')).toBe('https://example.com/');
  });
});

describe('singleHttpUrl limits and credentials', () => {
  it('refuses a link with credentials, as isSafeExternalUrl does', () => {
    expect(singleHttpUrl('https://user:pw@example.com/')).toBeUndefined();
    expect(singleHttpUrl('https://user@example.com/')).toBeUndefined();
    const built = buildQuickCaptureUrl(ORIGIN, 'https://user:pw@example.com/');
    expect(params(built).has('url')).toBe(false);
    expect(params(built).get('text')).toBe('https://user:pw@example.com/');
  });

  it('refuses a link whose encoded form exceeds the value limit', () => {
    // 1000 'é' is short raw but encodes to 6000 characters.
    const link = `https://example.com/${'é'.repeat(1000)}`;
    expect(singleHttpUrl(link)).toBeUndefined();
  });
});

describe('capTextForShare', () => {
  it('does not leave a dangling high surrogate at the cut', () => {
    const text = `${'a'.repeat(SHARE_VALUE_LIMIT - 1)}\uD83D\uDE00`;
    const capped = capTextForShare(text);
    expect(capped).toHaveLength(SHARE_VALUE_LIMIT - 1);
    expect(() => encodeURIComponent(capped)).not.toThrow();
  });

  it('keeps whole surrogate pairs when they fit', () => {
    expect(capTextForShare('a\uD83D\uDE00')).toBe('a\uD83D\uDE00');
  });

  it('caps very long inputs with surrogate pairs and lone surrogates cleanly', () => {
    const withLone = `${'a'.repeat(5)} \uD800 ${'b'.repeat(20_000)}`;
    const loneResult = capTextForShare(withLone);
    expect(loneResult.startsWith('aaaaa \uFFFD bbb')).toBe(true);
    // Two spaces (%20 = +2 each) and one \uFFFD (%EF%BF%BD = +8) consume 12 extra encoded chars.
    expect(loneResult).toHaveLength(SHARE_VALUE_LIMIT - 12);
    expect(encodeURIComponent(loneResult).length).toBe(SHARE_VALUE_LIMIT);

    const danglingAtCap = `${'a'.repeat(SHARE_VALUE_LIMIT - 1)}\uD83D\uDE00${'z'.repeat(10_000)}`;
    const capped = capTextForShare(danglingAtCap);
    expect(capped).toHaveLength(SHARE_VALUE_LIMIT - 1);
    expect(() => encodeURIComponent(capped)).not.toThrow();

    const pairAtCap = `${'a'.repeat(SHARE_VALUE_LIMIT - 12)}\uD83D\uDE00${'z'.repeat(10_000)}`;
    expect(capTextForShare(pairAtCap)).toBe(
      `${'a'.repeat(SHARE_VALUE_LIMIT - 12)}\uD83D\uDE00`,
    );
  });
});

describe('registerQuickCaptureShortcut', () => {
  function fakeShortcut(result = true) {
    return {
      register: vi.fn(() => result),
      unregister: vi.fn(),
    };
  }

  it('registers the default accelerator and reports success', () => {
    const globalShortcut = fakeShortcut(true);
    const onTrigger = vi.fn();
    const shortcut = registerQuickCaptureShortcut({
      globalShortcut,
      onTrigger,
    });
    expect(shortcut.registered).toBe(true);
    expect(globalShortcut.register).toHaveBeenCalledWith(
      'CommandOrControl+Alt+Shift+N',
      onTrigger,
    );
    expect(QUICK_CAPTURE_ACCELERATOR).toBe('CommandOrControl+Alt+Shift+N');
  });

  it('reports false without throwing when another app owns the shortcut', () => {
    const globalShortcut = fakeShortcut(false);
    const shortcut = registerQuickCaptureShortcut({
      globalShortcut,
      onTrigger: vi.fn(),
    });
    expect(shortcut.registered).toBe(false);
    shortcut.unregister();
    expect(globalShortcut.unregister).not.toHaveBeenCalled();
  });

  it('reports false when register throws', () => {
    const globalShortcut = {
      register: vi.fn(() => {
        throw new Error('invalid accelerator');
      }),
      unregister: vi.fn(),
    };
    const shortcut = registerQuickCaptureShortcut({
      globalShortcut,
      onTrigger: vi.fn(),
    });
    expect(shortcut.registered).toBe(false);
  });

  it('unregisters once when a registered shortcut is released', () => {
    const globalShortcut = fakeShortcut(true);
    const shortcut = registerQuickCaptureShortcut({
      globalShortcut,
      accelerator: 'CommandOrControl+Alt+M',
      onTrigger: vi.fn(),
    });
    shortcut.unregister();
    shortcut.unregister();
    expect(globalShortcut.unregister).toHaveBeenCalledTimes(1);
    expect(globalShortcut.unregister).toHaveBeenCalledWith(
      'CommandOrControl+Alt+M',
    );
  });
});
