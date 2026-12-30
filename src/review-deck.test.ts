import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Capture, NoteEdit, OutboxItem } from './offline/outbox';
import {
  CHECK_LIBRARY,
  NOT_ACCEPTED,
  NOTE_CHANGED,
  NOTE_GONE,
  OUT_OF_NOTES,
  type Decision,
} from './offline/sender';
import {
  createChangesDeck,
  createKeptDeck,
  formatWhen,
  nameOfNote,
  questionFor,
} from './review-deck';

const NOW = new Date(2026, 11, 28, 15, 0).getTime();
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const edit = (fields: Partial<NoteEdit> = {}): NoteEdit => ({
  kind: 'note',
  id: 'edit',
  owner: 'ada',
  queuedAt: NOW - HOUR,
  state: 'conflict',
  reason: NOTE_CHANGED,
  threadId: 't',
  noteId: 'n',
  baseRevision: 1,
  attempted: [],
  title: 'Tea',
  text: 'My words',
  otherText: 'Other words',
  ...fields,
});

const capture = (fields: Partial<Capture> = {}): Capture => ({
  kind: 'capture',
  id: 'capture',
  owner: 'ada',
  queuedAt: NOW - HOUR,
  state: 'refused',
  reason: OUT_OF_NOTES,
  mode: 'note',
  body: { sourceUrl: 'https://example.com/a' },
  ...fields,
});

const labels = (item: OutboxItem) =>
  questionFor(item, undefined, NOW).buttons.map(({ label }) => label);

let items: OutboxItem[];
let copyText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
let offline: Parameters<typeof createChangesDeck>[0]['offline'];

const deck = () => createChangesDeck({ offline, copyText, now: () => NOW });

beforeEach(() => {
  items = [];
  copyText = vi.fn(async () => {});
  offline = {
    attention: () => items,
    giveUp: vi.fn(async (id: string) => {
      items = items.filter((item) => item.id !== id);
    }),
    keepBoth: vi.fn(async (): Promise<Decision> => 'done'),
    keepOther: vi.fn(async (): Promise<Decision> => 'done'),
    useMine: vi.fn(async (): Promise<Decision> => 'done'),
    saveAsBookmark: vi.fn(async () => {}),
    tryAgain: vi.fn(async () => {}),
    status: () => ({ offline: false, waiting: 0, attention: items.length }),
    titleOf: async (item) => (item.kind === 'note' ? item.title : undefined),
  };
});

describe('a note with two versions', () => {
  it('names the note and tells where each version comes from', () => {
    const question = questionFor(edit(), 'Tea', NOW);
    expect(question.heading).toBe('“Tea” was changed in two places');
    expect(question.panes).toMatchObject([
      { label: 'Your version', text: 'My words' },
      {
        label: 'The other version',
        note: 'From another device or a browser',
        text: 'Other words',
      },
    ]);
    expect(question.panes[0].note).toMatch(/^You wrote it here today at /);
    expect(labels(edit())).toEqual([
      'Keep mine',
      'Keep the other',
      'Keep both',
    ]);
    expect(question.leave).toBe('Decide later');
    expect(question.detail).toContain('30 days');
  });

  it('uses the beginning of the text when the title is not known', () => {
    const name = (text: string, otherText?: string) =>
      nameOfNote(edit({ text, otherText }));
    expect(name('\n\n## **Green** tea\nmore')).toBe('Green tea');
    expect(name('- [ ] Buy milk')).toBe('Buy milk');
    expect(name('12. Buy milk')).toBe('Buy milk');
    expect(name('2026 was good')).toBe('2026 was good');
    expect(name(' \n---\n', 'Theirs')).toBe('Theirs');
    expect(name('', '')).toBe('Untitled note');
    expect(name('😀'.repeat(100))).toBe(`${'😀'.repeat(79)}…`);
    expect(nameOfNote(edit(), 'Title\nof two lines')).toBe(
      'Title of two lines',
    );
  });

  it.each([
    ['mine', 'useMine', 'Your version is in the note now.'],
    ['other', 'keepOther', 'The other version stays in the note.'],
    ['both', 'keepBoth', 'Both versions are in the note now'],
  ] as const)('carries out "%s"', async (choice, method, said) => {
    items = [edit()];
    const outcome = await deck().choose('edit', choice);
    expect(offline[method]).toHaveBeenCalledExactlyOnceWith('edit');
    expect(outcome.done).toBe(true);
    expect(outcome.said).toContain(said);
    // The clipboard belongs to the user.
    expect(copyText).not.toHaveBeenCalled();
  });

  it.each([
    ['changed', 'There is a newer version now. Please have another look.'],
    ['unreachable', 'Both versions are safe on this computer.'],
    ['refused', 'Both versions are safe on this computer.'],
    ['too-long', 'longer than a note can be'],
    ['sign-in', 'Sign in to Notesploy again first.'],
    ['later', 'Try again in a few minutes.'],
  ] as const)('leaves the question when it is "%s"', async (decision, said) => {
    items = [edit()];
    offline.useMine = async () => decision;
    const outcome = await deck().choose('edit', 'mine');
    expect(outcome.done).toBe(false);
    expect(outcome.said).toContain(said);
  });

  it('says that nothing was changed when the other version cannot be checked', async () => {
    items = [edit()];
    offline.keepOther = async () => 'unreachable';
    expect(await deck().choose('edit', 'other')).toEqual({
      done: false,
      said: 'Notesploy can’t be reached right now. Notesploy could not check the other version, so nothing was changed. Try again in a few minutes.',
    });
  });

  it('says when the other version was written in this app', () => {
    const [, other] = questionFor(
      edit({ isOtherFromHere: true }),
      'Tea',
      NOW,
    ).panes;
    expect(other.note).toBe('From another window of Notesploy');
  });

  it.each([
    [false, 'when you’re online'],
    [true, 'when Notesploy can be reached'],
  ])(
    'does not say that something is being sent without a connection (network up: %s)',
    async (networkUp, when) => {
      items = [capture()];
      offline.status = () => ({
        offline: true,
        networkUp,
        waiting: 0,
        attention: 1,
      });
      const said = `It waits on this computer and is sent ${when}.`;
      for (const choice of ['again', 'bookmark'] as const) {
        expect(await deck().choose('capture', choice)).toEqual({
          done: true,
          said,
        });
      }
    },
  );

  it('knows whether it is the network or Notesploy', async () => {
    items = [edit()];
    offline.useMine = async () => 'unreachable';
    const status = { offline: true, waiting: 0, attention: 1 };
    offline.status = () => ({ ...status, networkUp: true });
    const said = async () => (await deck().choose('edit', 'mine')).said;
    expect(await said()).toMatch(/^Notesploy can’t be reached right now\./);
    offline.status = () => ({ ...status, networkUp: false });
    expect(await said()).toMatch(/^You’re offline\./);
  });

  it('finds the longer text that has taken the place of a shorter one', async () => {
    items = [edit()];
    const changes = deck();
    await changes.question('edit');
    expect(changes.latest('edit')).toBe('edit');
    items = [edit({ id: 'x', noteId: 'other note' }), edit({ id: 'edit 2' })];
    expect(changes.latest('edit')).toBe('edit 2');
    items = [];
    expect(changes.latest('edit')).toBeUndefined();
    expect(await changes.question('edit')).toBeUndefined();
    expect(await changes.choose('edit', 'mine')).toEqual({ done: false });
  });
});

describe('a note that is gone', () => {
  const gone = edit({ state: 'refused', reason: NOTE_GONE });

  it('keeps both texts within reach', () => {
    const question = questionFor(gone, 'Tea', NOW);
    expect(question.heading).toBe('“Tea” is no longer in your Library');
    expect(question.panes).toHaveLength(2);
    expect(labels(gone)).toEqual(['Copy my text and remove it here']);
    expect(labels({ ...gone, reason: NOT_ACCEPTED })).toEqual([
      'Try again',
      'Copy my text and remove it here',
    ]);
    const alone = { ...gone, otherText: undefined };
    expect(questionFor(alone, 'Tea', NOW).panes).toHaveLength(1);
  });

  it('is removed only with the text on the clipboard', async () => {
    items = [gone];
    copyText.mockRejectedValueOnce(new Error('locked'));
    expect(await deck().choose('edit', 'remove')).toEqual({
      done: false,
      said: 'Your text could not be copied, so nothing was changed.',
    });
    expect(offline.giveUp).not.toHaveBeenCalled();
    expect(await deck().choose('edit', 'remove')).toEqual({
      done: true,
      said: 'The text is on the clipboard.',
    });
    expect(copyText).toHaveBeenLastCalledWith('My words');
    // The other text was not copied, so it stays within reach as well.
    expect(offline.giveUp).toHaveBeenCalledExactlyOnceWith('edit', 'both');
  });
});

describe('something that was not saved', () => {
  it('can be a bookmark when the month has no notes left', async () => {
    const link = capture();
    const question = questionFor(link, undefined, NOW);
    expect(question.heading).toBe(
      'You have used all your notes for this month',
    );
    expect(question.detail).toBe(
      'You can keep the link as a bookmark now, or save it as a note next month or after an upgrade.',
    );
    expect(labels(link)).toEqual([
      'Save as bookmark',
      'Try as a note again',
      'Copy and remove',
    ]);
    items = [link];
    expect((await deck().choose('capture', 'bookmark')).done).toBe(true);
    expect(offline.saveAsBookmark).toHaveBeenCalledWith('capture');

    // A passage has no place in a bookmark.
    const passage = capture({
      body: { pastedText: 'A passage', sourceUrl: 'https://example.com/a' },
    });
    expect(labels(passage)).not.toContain('Save as bookmark');
  });

  it('shows and copies all of it', async () => {
    items = [
      capture({
        body: { pastedText: 'A passage', sourceUrl: 'https://example.com/a' },
      }),
    ];
    const both = 'A passage\n\nhttps://example.com/a';
    const changes = deck();
    expect((await changes.question('capture'))?.panes).toMatchObject([
      { label: 'The text', text: both },
    ]);
    await changes.choose('capture', 'remove');
    expect(copyText).toHaveBeenCalledWith(both);
    expect(offline.giveUp).toHaveBeenCalledWith('capture', 'mine');
  });

  it('is told apart by what happened', () => {
    const heading = (reason: string) =>
      questionFor(capture({ reason }), undefined, NOW).heading;
    expect(heading(NOT_ACCEPTED)).toBe('Notesploy did not accept this');
    expect(heading(CHECK_LIBRARY)).toBe('This may already be saved');
    expect(heading('Something new.')).toBe('This was not saved');
    expect(labels(capture({ reason: CHECK_LIBRARY }))).toEqual([
      'Try again',
      'Copy and remove',
    ]);
  });

  it('is sent again', async () => {
    items = [capture()];
    expect((await deck().choose('capture', 'again')).done).toBe(true);
    expect(offline.tryAgain).toHaveBeenCalledWith('capture');
  });

  it('collects what is copied one after the other', async () => {
    items = [
      capture({ id: 'a', body: { sourceUrl: 'https://example.com/a' } }),
      capture({ id: 'b', body: { sourceUrl: 'https://example.com/b' } }),
    ];
    const changes = deck();
    await changes.choose('a', 'remove');
    expect((await changes.choose('b', 'remove')).said).toBe(
      '2 texts are on the clipboard, one below the other.',
    );
    expect(copyText).toHaveBeenLastCalledWith(
      'https://example.com/a\n\nhttps://example.com/b',
    );
  });
});

describe('versions that were not kept', () => {
  const kept = (item: OutboxItem[]) =>
    createKeptDeck({
      offline: { ...offline, kept: () => item },
      now: () => NOW,
    });

  it.each([
    ['mine', ['My words']],
    ['other', ['Other words']],
    ['both', ['My words', 'Other words']],
  ] as const)('shows what was given up: %s', async (gaveUp, texts) => {
    const item = edit({ state: 'kept', keptAt: NOW - 2 * DAY, gaveUp });
    const versions = kept([item]);
    expect(versions.ids()).toEqual(['edit']);
    const question = await versions.question('edit');
    expect(question?.panes.map(({ text }) => text)).toEqual(texts);
    expect(question?.heading).toBe('“Tea”');
    expect(question?.detail).toMatch(
      /^You decided against this on 26 December at .* until 25 January 2027\.$/,
    );
    expect(question?.buttons).toEqual([]);
    expect(await versions.choose('edit', 'mine')).toEqual({ done: false });
  });

  it('shows links and texts too', async () => {
    const link = capture({ state: 'kept', keptAt: NOW });
    const question = await kept([link]).question('capture');
    expect(question?.heading).toBe('A link you removed');
    expect(await kept([]).question('capture')).toBeUndefined();
  });
});

describe('formatWhen', () => {
  it('uses the words people use', () => {
    const at = (time: number) => formatWhen(time, NOW);
    expect(at(NOW - HOUR)).toMatch(/^today at \d/);
    expect(at(NOW - 16 * HOUR)).toMatch(/^yesterday at /);
    expect(at(NOW - 3 * DAY)).toMatch(/^on 25 December at /);
    expect(at(NOW - 400 * DAY)).toMatch(/^on 23 November 2025 at /);
  });
});
