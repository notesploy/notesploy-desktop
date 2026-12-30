import { describe, expect, it } from 'vitest';
import { keepOpenNotes, parseOpenNotes, type OpenNote } from './open-notes';
import { encodeRouteData, findNote } from './router-data';

const page = (...notes: { id: string; text: string; revision: number }[]) =>
  encodeRouteData('routes/library.thread', { thread: { id: 't', notes } });
const hash = (text: string) => `hash of ${text}`;
const open = (changes: Partial<OpenNote> = {}): OpenNote => ({
  noteId: 'n1',
  text: 'Mine',
  revision: 3,
  own: [],
  ...changes,
});
const theirs = page(
  { id: 'n1', text: 'Theirs', revision: 4 },
  { id: 'n2', text: 'Also new', revision: 9 },
);

describe('keepOpenNotes', () => {
  it('keeps the open note on the version its editor shows, and only that note', () => {
    const kept = keepOpenNotes(theirs, [open()], hash) ?? '';
    expect(findNote(kept, 'n1')).toEqual({ text: 'Mine', revision: 3 });
    expect(findNote(kept, 'n2')).toEqual({ text: 'Also new', revision: 9 });
  });

  it.each([
    ['nothing newer', open({ revision: 4, text: 'Theirs' })],
    ['an older page than the editor', open({ revision: 5 })],
    ['the text the editor began with', open({ text: 'Theirs' })],
    ['a text the page has sent itself', open({ own: ['hash of Theirs'] })],
    ['a note of another page', open({ noteId: 'n3' })],
  ])('leaves the page alone when it has %s', (_what, note) => {
    expect(keepOpenNotes(theirs, [note], hash)).toBeUndefined();
  });

  it('also holds back what another window has saved on this computer', () => {
    // The server does not have it yet, so it comes with the revision the editor shows.
    const kept = keepOpenNotes(theirs, [open({ revision: 4 })], hash) ?? '';
    expect(findNote(kept, 'n1')).toEqual({ text: 'Mine', revision: 4 });
  });

  it('leaves alone what is no page data', () => {
    for (const body of ['', '<h1>Error</h1>', '{"notes":[]}']) {
      expect(keepOpenNotes(body, [open()], hash)).toBeUndefined();
    }
  });
});

describe('parseOpenNotes', () => {
  it('takes only what is complete', () => {
    const good = open({ own: ['one'] });
    const bad = [
      null,
      'n1',
      { ...good, revision: '3' },
      { ...good, text: undefined },
      { ...good, own: [1] },
    ];
    expect(parseOpenNotes([good, ...bad])).toEqual([good]);
    expect(parseOpenNotes({ 0: good })).toEqual([]);
  });
});
