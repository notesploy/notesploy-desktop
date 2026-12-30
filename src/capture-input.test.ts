import { describe, expect, it } from 'vitest';
import {
  HIGHLIGHT_MAX,
  LINK_LIMIT,
  LINK_ONLY_HELPS,
  LINK_WITH_PASSWORD,
  linksIn,
  loneLink,
  NOTHING_TO_SAVE,
  onlyLink,
  parseCapture,
  SITE_ROOT_MESSAGE,
  TOO_SHORT,
} from './capture-input';

const LINK = 'https://example.com/a';
const PASSAGE = `Charge for outcomes, not seats. More at ${LINK} and in the talk.`;

describe('loneLink', () => {
  it.each([
    [` ${LINK}\n`, LINK],
    ['HTTP://Example.com/a', 'http://example.com/a'],
    ['www.example.com/a', 'https://www.example.com/a'],
    ['youtu.be/dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ'],
    ['http://192.168.0.5:3000/x', 'http://192.168.0.5:3000/x'],
  ])('takes %j as a link', (text, link) => {
    expect(loneLink(text)).toBe(link);
  });

  it.each([
    '',
    'Buy the red one',
    `${LINK} and more`,
    `${LINK}\n${LINK}/b`,
    'next.js/app',
    'and/or',
    'example.com',
    'javascript:alert(1)',
    'file:///C:/Users/secret.txt',
    'https://user:pw@example.com/a',
  ])('does not take %j as one', (text) => {
    expect(loneLink(text)).toBeUndefined();
  });

  it('takes links as long as the server does', () => {
    const start = 'https://example.com/';
    const longest = start + 'a'.repeat(LINK_LIMIT - start.length);
    expect(loneLink(longest)).toBe(longest);
    expect(loneLink(`${longest}a`)).toBeUndefined();
  });
});

describe('linksIn', () => {
  it('leaves out the punctuation of the sentence', () => {
    expect(
      linksIn(
        `See ${LINK}, (${LINK}/b) and “${LINK}/c”. Also ${LINK}/d_(tea)! And ${LINK}.`,
      ),
    ).toEqual([LINK, `${LINK}/b`, `${LINK}/c`, `${LINK}/d_(tea)`]);
  });
});

describe('onlyLink', () => {
  it('finds the one link in a passage, and no more than one', () => {
    expect(onlyLink(PASSAGE)).toBe(LINK);
    expect(onlyLink(`${PASSAGE} ${LINK}/b`)).toBeUndefined();
    expect(onlyLink('No link in here at all.')).toBeUndefined();
  });
});

describe('parseCapture', () => {
  const note = (body: object) => ({
    ok: true,
    capture: { mode: 'note', body },
  });
  const bookmark = (sourceUrl: string) => ({
    ok: true,
    capture: { mode: 'bookmark', body: { sourceUrl } },
  });
  const refused = (message: string) => ({ ok: false, message });

  it('saves a link as a note or only as a link', () => {
    const text = ` ${LINK} `;
    expect(parseCapture({ text, linkOnly: false })).toEqual(
      note({ sourceUrl: LINK }),
    );
    expect(parseCapture({ text, linkOnly: true })).toEqual(bookmark(LINK));
  });

  it('keeps the words around a link, unless only the link is wanted', () => {
    expect(parseCapture({ text: PASSAGE, linkOnly: false })).toEqual(
      note({ kind: 'highlight', pastedText: PASSAGE }),
    );
    expect(parseCapture({ text: PASSAGE, linkOnly: true })).toEqual(
      bookmark(LINK),
    );
  });

  it('keeps every word of a long text', () => {
    const text = 'слово '.repeat(HIGHLIGHT_MAX / 6 - 1).trim();
    expect(parseCapture({ text })).toEqual(
      note({ kind: 'highlight', pastedText: text }),
    );
  });

  it.each([
    'https://example.com',
    'https://example.com/?utm_source=x',
    'https://example.com/#top',
  ])('makes no note of the homepage %s, but keeps its link', (text) => {
    expect(parseCapture({ text, linkOnly: false })).toEqual(
      refused(`${SITE_ROOT_MESSAGE} ${LINK_ONLY_HELPS}`),
    );
    expect(parseCapture({ text, linkOnly: true }).ok).toBe(true);
  });

  it.each(['https://example.com/?p=12', 'https://example.com/#/post/1'])(
    'does not mistake %s for a homepage',
    (text) => expect(parseCapture({ text }).ok).toBe(true),
  );

  it.each([
    ['nothing', { text: '  ' }, NOTHING_TO_SAVE],
    ['something that is not text', { text: 5 }, NOTHING_TO_SAVE],
    ['no message at all', null, NOTHING_TO_SAVE],
    ['too little text', { text: 'Buy the red one' }, TOO_SHORT],
    ['a bare domain', { text: 'notesploy.com' }, SITE_ROOT_MESSAGE],
    [
      'a link with a password',
      { text: 'https://user:pw@example.com/a' },
      LINK_WITH_PASSWORD,
    ],
    [
      'text as a link',
      { text: 'There is no link in this text.', linkOnly: true },
      'There is no link here. Use Save instead.',
    ],
    [
      'two links as one',
      { text: `${LINK} ${LINK}/b`, linkOnly: true },
      'There is more than one link here. Use Save to keep the text.',
    ],
    [
      'too much text',
      { text: 'x'.repeat(HIGHLIGHT_MAX + 1) },
      'This text has 60,001 characters, and 60,000 fit in one save. Shorten it, or save it in parts.',
    ],
  ])('explains what is wrong with %s', (_name, value, message) => {
    expect(parseCapture(value)).toEqual(refused(message));
  });
});
