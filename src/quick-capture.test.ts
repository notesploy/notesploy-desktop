import { describe, expect, it, vi } from 'vitest';
import {
  buildQuickCaptureUrl,
  QUICK_CAPTURE_ACCELERATOR,
  registerQuickCaptureShortcut,
  sharedText,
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

  it('never puts text into an address, whatever it is', () => {
    // The empty parameter keeps the page from bringing back an earlier link.
    const empty = `${ORIGIN}/share?text=`;
    for (const value of [
      '',
      ' \n\t ',
      'a password or a note',
      'read this https://example.com/a later',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///C:/Users/secret.txt',
      'https://user:pw@example.com/',
      'bad \uD800 text',
      `https://example.com/${'a'.repeat(SHARE_URL_LIMIT)}`,
      // 1000 'é' is short raw but encodes to 6000 characters.
      `https://example.com/${'é'.repeat(1000)}`,
    ]) {
      expect(buildQuickCaptureUrl(ORIGIN, value)).toBe(empty);
    }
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
  });

  it('takes a longer link where there is room for it', () => {
    const link = `https://example.com/${'a'.repeat(SHARE_URL_LIMIT)}`;
    expect(singleHttpUrl(link)).toBeUndefined();
    expect(singleHttpUrl(link, 8192)).toBe(link);
  });
});

describe('sharedText', () => {
  it('reads the link or the text of a link to the share page', () => {
    expect(sharedText('/share?url=https%3A%2F%2Fexample.com%2Fa&title=A')).toBe(
      'https://example.com/a',
    );
    expect(sharedText('/share?text=Some+words+%26+more')).toBe(
      'Some words & more',
    );
    expect(sharedText('/share?title=Tea')).toBe('Tea');
    expect(sharedText('/share')).toBe('');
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
