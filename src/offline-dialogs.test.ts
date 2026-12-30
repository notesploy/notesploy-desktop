import { describe, expect, it, vi } from 'vitest';
import {
  createOfflineDialogs,
  excerpt,
  excerptsOfBoth,
  formatAge,
  formatSize,
  type MessageBox,
  type OfflineDialogDeps,
} from './offline-dialogs';
import type { Capture, NoteEdit, OutboxItem } from './offline/outbox';
import { OFFLINE_MESSAGE } from './offline/responder';
import { NOT_ACCEPTED, NOTE_GONE } from './offline/sender';

const NOW = 1_800_000_000_000;

const conflict: NoteEdit = {
  kind: 'note',
  id: 'edit',
  owner: 'ada',
  queuedAt: NOW,
  state: 'conflict',
  reason: 'This note was also changed somewhere else.',
  threadId: 't',
  noteId: 'n',
  baseRevision: 1,
  attempted: [],
  text: 'My words',
  otherText: 'Other words',
};

const refused: Capture = {
  kind: 'capture',
  id: 'capture',
  owner: 'ada',
  queuedAt: NOW,
  state: 'refused',
  reason: 'You have used all your notes for this month.',
  mode: 'note',
  body: { sourceUrl: 'https://example.com/a' },
};

/** `answers` are the labels of the buttons that get pressed, in order. */
function setup(
  answers: string[],
  items: OutboxItem[] = [],
  overrides: Partial<OfflineDialogDeps['offline']> = {},
) {
  const boxes: MessageBox[] = [];
  const offline = {
    attention: () => items,
    discard: vi.fn(async () => {}),
    keepsCopy: () => true,
    setKeepCopy: vi.fn(async () => {}),
    status: () => ({ offline: false, waiting: 0, attention: items.length }),
    summary: () => ({
      notes: 12,
      bytes: 5 * 1024 * 1024,
      syncedAt: NOW - 5 * 60_000,
      canStore: true,
    }),
    keepOther: vi.fn(async () => true),
    updateNow: vi.fn(async () => true),
    tryAgain: vi.fn(async () => {}),
    useMine: vi.fn(async () => true),
    ...overrides,
  } satisfies OfflineDialogDeps['offline'];
  const copyText = vi.fn();
  const dialogs = createOfflineDialogs({
    offline,
    ask: async (box) => {
      boxes.push(box);
      const answer = answers.shift();
      if (answer === undefined) return box.cancelId;
      expect(box.buttons).toContain(answer);
      return box.buttons.indexOf(answer);
    },
    copyText,
    now: () => NOW,
  });
  return { dialogs, boxes, offline, copyText };
}

describe('the offline copy dialog', () => {
  it('says what is kept and how old it is', async () => {
    const { dialogs, boxes } = setup([]);
    await dialogs.showCopy();
    expect(boxes[0].message).toBe('12 notes are available offline');
    expect(boxes[0].detail).toContain('5.0 MB');
    expect(boxes[0].detail).toContain('Last updated 5 min ago.');
  });

  it.each([
    [1, '1 change is waiting to be sent. It is sent while'],
    [2, '2 changes are waiting to be sent. They are sent while'],
  ])('says when %i waiting changes are sent', async (waiting, text) => {
    const { dialogs, boxes } = setup([], [], {
      status: () => ({ offline: true, waiting, attention: 0 }),
    });
    await dialogs.showCopy();
    expect(boxes[0].detail).toContain(`${text} Notesploy is running.`);
  });

  it('turns the copy off only when asked to', async () => {
    const { dialogs, offline } = setup(['Done', 'Turn off and delete']);
    await dialogs.showCopy();
    expect(offline.setKeepCopy).not.toHaveBeenCalled();
    await dialogs.showCopy();
    expect(offline.setKeepCopy).toHaveBeenCalledWith(false);
  });

  it('offers to turn it on again', async () => {
    const { dialogs, offline } = setup(['Turn on'], [], {
      keepsCopy: () => false,
    });
    await dialogs.showCopy();
    expect(offline.setKeepCopy).toHaveBeenCalledWith(true);
  });

  it('says so when an update did not finish', async () => {
    const { dialogs, boxes } = setup(['Update now'], [], {
      updateNow: vi.fn(async () => false),
    });
    await dialogs.showCopy();
    expect(boxes[1].message).toContain('could not be fully updated');
  });

  it('does not blame the network when Notesploy does not answer', async () => {
    const { dialogs, boxes } = setup([], [], {
      status: () => ({
        offline: true,
        networkUp: true,
        waiting: 0,
        attention: 0,
      }),
    });
    await dialogs.needsConnection();
    expect(boxes[0].message).toMatch(/^Can’t reach Notesploy/);
  });

  it('lets other dialogs open while it updates, and then says so', async () => {
    let finish = (_done: boolean) => {};
    const { dialogs, boxes, offline } = setup(['Update now'], [], {
      updateNow: vi.fn(
        () => new Promise<boolean>((resolve) => (finish = resolve)),
      ),
    });
    const shown = dialogs.showCopy();
    await vi.waitFor(() => expect(offline.updateNow).toHaveBeenCalled());
    await dialogs.needsConnection();
    expect(boxes[1].message).toBe(OFFLINE_MESSAGE);
    finish(true);
    await shown;
    expect(boxes[2].message).toBe('The offline copy is up to date.');
  });

  it('opens once, however often it is asked for', async () => {
    const { dialogs, boxes } = setup([]);
    await Promise.all([dialogs.showCopy(), dialogs.review()]);
    expect(boxes).toHaveLength(1);
  });
});

describe('changes that need a decision', () => {
  it('shows both versions and does nothing by default', async () => {
    const { dialogs, boxes, offline, copyText } = setup([], [conflict]);
    await dialogs.review();
    expect(boxes[0].detail).toContain('My words');
    expect(boxes[0].detail).toContain('Other words');
    expect(boxes[0].defaultId).toBe(0);
    expect(boxes[0].buttons[0]).toBe('Decide later');
    expect(offline.useMine).not.toHaveBeenCalled();
    expect(offline.discard).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
  });

  it.each([
    ['Keep the other version', 'My words'],
    ['Use my version', 'Other words'],
  ])(
    '%s: puts the one that is given up on the clipboard',
    async (button, text) => {
      const { dialogs, boxes, offline, copyText } = setup([button], [conflict]);
      await dialogs.review();
      expect(copyText.mock.calls).toEqual([[text]]);
      expect(boxes[1].message).toContain('clipboard');
      expect(offline.discard).not.toHaveBeenCalled();
    },
  );

  it('keeps both versions when the other one cannot be checked', async () => {
    const { dialogs, boxes, offline, copyText } = setup(
      ['Keep the other version'],
      [conflict],
      { keepOther: vi.fn(async () => false) },
    );
    await dialogs.review();
    expect(offline.discard).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
    expect(boxes[1].detail).toContain('Both versions are still kept.');
  });

  it('puts a refused edit on the clipboard before it is removed', async () => {
    const { dialogs, offline, copyText } = setup(
      ['Copy my text and remove it here'],
      [{ ...conflict, state: 'refused', reason: NOTE_GONE }],
    );
    await dialogs.review();
    expect(copyText).toHaveBeenCalledWith('My words');
    expect(copyText.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(offline.discard).mock.invocationCallOrder[0],
    );
  });

  it('keeps the change when it could not be saved after all', async () => {
    const { dialogs, boxes, offline } = setup(['Use my version'], [conflict], {
      useMine: vi.fn(async () => false),
    });
    await dialogs.review();
    expect(offline.discard).not.toHaveBeenCalled();
    expect(boxes[1].detail).toContain('still kept on this computer');
  });

  it('shows the other version again when it has changed meanwhile', async () => {
    const items: OutboxItem[] = [conflict];
    const { dialogs, boxes, copyText } = setup(
      ['Use my version', 'Decide later'],
      items,
      {
        useMine: vi.fn(async () => {
          items[0] = { ...conflict, otherText: 'Newer words' };
          return false;
        }),
      },
    );
    await dialogs.review();
    expect(boxes).toHaveLength(2);
    expect(boxes[1].message).toContain('changed again');
    expect(boxes[1].detail).toContain('Newer words');
    expect(copyText).not.toHaveBeenCalled();
  });

  it('can try a refused edit again, unless its note is gone', async () => {
    const edit = { ...conflict, state: 'refused' as const };
    const again = setup(['Try again'], [{ ...edit, reason: NOT_ACCEPTED }]);
    await again.dialogs.review();
    expect(again.offline.tryAgain).toHaveBeenCalledWith('edit');
    const gone = setup([], [{ ...edit, reason: NOTE_GONE }]);
    await gone.dialogs.review();
    expect(gone.boxes[0].buttons).not.toContain('Try again');
  });

  it('can try a refused capture again', async () => {
    const { dialogs, offline } = setup(['Try again'], [refused]);
    await dialogs.review();
    expect(offline.tryAgain).toHaveBeenCalledWith('capture');
  });
});

describe('texts', () => {
  it('formats sizes and ages', () => {
    expect(formatSize(1_000)).toBe('less than 1 MB');
    expect(formatSize(123.4 * 1024 * 1024)).toBe('123 MB');
    expect(formatAge(20_000)).toBe('just now');
    expect(formatAge(60 * 60_000)).toBe('1 hour ago');
    expect(formatAge(49 * 60 * 60_000)).toBe('2 days ago');
  });

  it('shows both versions from where they part', () => {
    const common = 'The same beginning of a long note. '.repeat(20);
    const [mine, other] = excerptsOfBoth(
      `${common}My end`,
      `${common}Another end 🙂`,
    );
    expect(mine).toMatch(/^…\S.*My end$/);
    expect(other).toMatch(/^…\S.*Another end 🙂$/);
    expect(mine.length).toBeLessThan(100);
    expect(excerptsOfBoth('Tea', 'Teapot')).toEqual(['Tea', 'Teapot']);
    // One continues where the other stops.
    expect(excerptsOfBoth(common, `${common}more`)[1]).toContain('more');
  });

  it('shortens long text without cutting an emoji in half', () => {
    const short = excerpt('🙂'.repeat(400));
    expect(short.endsWith('🙂…')).toBe(true);
    expect(excerpt('  ')).toBe('(empty)');
  });
});
