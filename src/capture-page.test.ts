import { describe, expect, it } from 'vitest';
import {
  captureContent,
  capturePageUrl,
  clipboardContent,
  HIGHLIGHT_MAX,
  parseCapture,
  renderCapturePage,
} from './capture-page';
import { buildQuickCaptureUrl } from './quick-capture';

const LONG_TEXT = 'A passage that is long enough to keep.';

describe('captureContent', () => {
  it('finds the link or the text in the address of the share page', () => {
    const origin = 'https://app.notesploy.com';
    const read = (text: string) =>
      captureContent(buildQuickCaptureUrl(origin, text));
    expect(read('https://example.com/a?b=1&c=2').url).toBe(
      'https://example.com/a?b=1&c=2',
    );
    expect(read('Some words & more').text).toBe('Some words & more');
    expect(read('')).toEqual({ url: undefined, text: undefined });
  });
});

describe('clipboardContent', () => {
  it('keeps all of a long text, which the address has no room for', () => {
    const text = 'word '.repeat(HIGHLIGHT_MAX / 5 - 1).trim();
    expect(clipboardContent(`\n${text} `).text).toBe(text);
  });

  it('lets the form say that a text is too long', () => {
    const { text } = clipboardContent('x'.repeat(HIGHLIGHT_MAX * 3));
    expect(parseCapture({ text, linkOnly: false }).ok).toBe(false);
  });

  it('can be shown although the cut went through an emoji', () => {
    const content = clipboardContent(`${'x'.repeat(HIGHLIGHT_MAX)}🙂`);
    expect(() => capturePageUrl(content, false)).not.toThrow();
  });
});

describe('parseCapture', () => {
  it('saves a link as a note or only as a link', () => {
    const text = ' https://example.com/a ';
    const body = { sourceUrl: 'https://example.com/a' };
    expect(parseCapture({ text, linkOnly: false })).toEqual({
      ok: true,
      capture: { mode: 'note', body },
    });
    expect(parseCapture({ text, linkOnly: true })).toEqual({
      ok: true,
      capture: { mode: 'bookmark', body },
    });
  });

  it('saves text as a highlight', () => {
    expect(parseCapture({ text: LONG_TEXT, linkOnly: false })).toEqual({
      ok: true,
      capture: {
        mode: 'note',
        body: { kind: 'highlight', pastedText: LONG_TEXT },
      },
    });
  });

  it.each([
    ['nothing', { text: '  ' }],
    ['too little text', { text: 'Short' }],
    ['too much text', { text: 'x'.repeat(HIGHLIGHT_MAX + 1) }],
    ['text as a link', { text: LONG_TEXT, linkOnly: true }],
    ['something that is not text', { text: 5 }],
    ['no message at all', null],
  ])('explains what is wrong with %s', (_name, value) => {
    const check = parseCapture(value);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.message).not.toBe('');
  });
});

describe('renderCapturePage', () => {
  it('shows what was on the clipboard as text, never as markup', () => {
    const page = renderCapturePage(
      { text: '</textarea><img src=x onerror=alert(1)>&amp;' },
      false,
    );
    expect(page).not.toContain('<img');
    expect(page).toContain(
      '&lt;/textarea&gt;&lt;img src=x onerror=alert(1)&gt;&amp;amp;',
    );
  });

  it('does not call the user offline when there is a network', () => {
    expect(renderCapturePage({}, false)).toContain('<p>You’re offline.');
    expect(renderCapturePage({}, false, false)).toContain('<p>You’re offline.');
    const page = renderCapturePage({}, false, true);
    expect(page).toContain('<p>Can’t reach Notesploy right now.');
    expect(page).not.toContain('offline');
  });

  it('allows no script of its own', () => {
    const page = renderCapturePage({}, true);
    expect(page).toContain("default-src 'none'");
    expect(page).not.toContain('<script');
    expect(page).toContain('class="dark"');
  });
});
