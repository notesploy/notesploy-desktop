import { describe, expect, it, vi } from 'vitest';
import type { OfflineStatus } from './offline/offline-mode';
import {
  createOfflineDialogs,
  excerpt,
  excerptsOfBoth,
  formatAge,
  formatSize,
  formatWait,
  type MessageBox,
  type OfflineDialogDeps,
} from './offline-dialogs';
import type { Capture, NoteEdit, OutboxItem } from './offline/outbox';
import { OFFLINE_MESSAGE } from './offline/responder';
import { NOT_ACCEPTED, NOTE_GONE, type Decision } from './offline/sender';
import type { Deck } from './review-deck';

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

const MINUTE = 60_000;

/** `answers` are the labels of the buttons that get pressed, in order. */
function setup(
  answers: string[],
  items: OutboxItem[] = [],
  overrides: Partial<OfflineDialogDeps['offline']> = {},
  { hasWindow = false, focused = true } = {},
) {
  const boxes: MessageBox[] = [];
  const decks: Deck[] = [];
  let kept: OutboxItem[] = [];
  const remove = async (id: string) => {
    const at = items.findIndex((item) => item.id === id);
    if (at >= 0) items.splice(at, 1);
  };
  const decide = async (id: string): Promise<Decision> => {
    await remove(id);
    return 'done';
  };
  const status: OfflineStatus = {
    offline: false,
    waiting: 0,
    attention: items.length,
  };
  const offline = {
    attention: () => items,
    giveUp: vi.fn(remove),
    keepsCopy: () => true,
    kept: () => kept,
    reconnect: vi.fn(async () => true),
    saveAsBookmark: vi.fn(remove),
    setKeepCopy: vi.fn(async () => {}),
    signingOut: vi.fn(),
    status: () => ({ ...status, attention: items.length }),
    summary: () => ({
      notes: 12,
      bytes: 5 * 1024 * 1024,
      syncedAt: NOW - 5 * MINUTE,
      canStore: true,
    }),
    titleOf: async () => 'Tea',
    keepBoth: vi.fn(decide),
    keepOther: vi.fn(decide),
    updateNow: vi.fn(async () => true),
    tryAgain: vi.fn(remove),
    tryNow: vi.fn(async () => {
      status.waiting = 0;
      return true;
    }),
    useMine: vi.fn(decide),
    ...overrides,
  } satisfies OfflineDialogDeps['offline'];
  const copyText = vi.fn(async (_text: string) => {});
  const notify = vi.fn();
  const dialogs = createOfflineDialogs({
    offline,
    ask: async (box) => {
      boxes.push(box);
      const answer = answers.shift();
      if (answer === undefined) return box.cancelId;
      expect(box.buttons).toContain(answer);
      return box.buttons.indexOf(answer);
    },
    showDeck: async (deck) => {
      if (hasWindow) decks.push(deck);
      return hasWindow;
    },
    copyText,
    isFocused: () => focused,
    notify,
    now: () => NOW,
  });
  return {
    dialogs,
    boxes,
    decks,
    offline,
    copyText,
    notify,
    status,
    keep: (list: OutboxItem[]) => {
      kept = list;
    },
  };
}

describe('the offline copy dialog', () => {
  it('says what is kept, how old it is and what is not in it', async () => {
    const { dialogs, boxes } = setup([]);
    await dialogs.showCopy();
    expect(boxes[0].message).toBe('12 notes are available offline');
    expect(boxes[0].detail).toContain(
      'These are your newest notes and older ones you opened on this computer. Search, Ask, audio, video and flashcard reviews need a connection.',
    );
    expect(boxes[0].detail).toContain('5.0 MB');
    expect(boxes[0].detail).toContain('It was last updated 5 min ago.');
    expect(boxes[0].buttons).toEqual([
      'Done',
      'Update now',
      'Delete offline copy…',
    ]);
  });

  it('deletes the copy only after a second question', async () => {
    const first = setup(['Done']);
    await first.dialogs.showCopy();
    const second = setup(['Delete offline copy…']);
    await second.dialogs.showCopy();
    for (const { offline } of [first, second]) {
      expect(offline.setKeepCopy).not.toHaveBeenCalled();
    }
    expect(second.boxes[1]).toEqual({
      message: 'Delete the offline copy?',
      detail:
        'You will not be able to open your notes without a connection. Changes that are not sent yet are kept.',
      buttons: ['Cancel', 'Delete'],
      defaultId: 0,
      cancelId: 0,
    });
    const third = setup(['Delete offline copy…', 'Delete']);
    await third.dialogs.showCopy();
    expect(third.offline.setKeepCopy).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('does not offer to delete the only notes within reach', async () => {
    const { dialogs, boxes, status } = setup([], [conflict]);
    Object.assign(status, { offline: true, waiting: 2 });
    await dialogs.showCopy();
    expect(boxes[0].buttons).toEqual(['Done', 'Update now']);
    expect(boxes[0].detail).toContain(
      '2 changes are waiting to be sent. That happens while Notesploy runs and is connected.',
    );
    expect(boxes[0].detail).toContain(
      'You can choose between the two versions',
    );
  });

  it('offers to turn it on again', async () => {
    const { dialogs, offline } = setup(['Turn on'], [], {
      keepsCopy: () => false,
    });
    await dialogs.showCopy();
    expect(offline.setKeepCopy).toHaveBeenCalledWith(true);
  });

  it('leads to the changes, also without a copy', async () => {
    const offline = [
      {},
      { keepsCopy: () => false },
      { summary: () => ({ notes: 0, bytes: 0, canStore: false }) },
    ];
    for (const overrides of offline) {
      const { dialogs, decks } = setup(
        ['Review 1 change…'],
        [conflict],
        overrides,
        { hasWindow: true },
      );
      await dialogs.showCopy();
      expect(decks.map(({ ids }) => ids())).toEqual([['edit']]);
    }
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

  it('leads to the versions that were not kept', async () => {
    const { dialogs, boxes, decks, keep } = setup(
      ['Versions not kept…'],
      [],
      {},
      { hasWindow: true },
    );
    keep([{ ...conflict, state: 'kept', keptAt: NOW }]);
    await dialogs.showCopy();
    expect(decks[0].name).toBe('Versions not kept');
    expect(decks[0].ids()).toEqual(['edit']);
    // Nobody has to look at them.
    expect(boxes[0].detail).not.toContain('attention');
  });

  it('opens once, however often it is asked for', async () => {
    const { dialogs, boxes } = setup([]);
    await Promise.all([dialogs.showCopy(), dialogs.review()]);
    expect(boxes).toHaveLength(1);
  });
});

describe('an update of the copy', () => {
  it('reports in a box when the window is in use', async () => {
    const { dialogs, boxes, notify } = setup(['Update now']);
    await dialogs.showCopy();
    expect(boxes[1]).toMatchObject({
      message: 'The offline copy is up to date',
      detail: '12 notes are ready to read offline.',
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it('never pulls the window to the front', async () => {
    const { dialogs, boxes, notify } = setup(
      ['Update now'],
      [],
      {},
      { focused: false },
    );
    await dialogs.showCopy();
    expect(boxes).toHaveLength(1);
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      'The offline copy is up to date',
      '12 notes are ready to read offline.',
    );
  });

  it('says so when it did not finish', async () => {
    const { dialogs, boxes } = setup(['Update now'], [], {
      updateNow: vi.fn(async () => false),
    });
    await dialogs.showCopy();
    expect(boxes[1].message).toContain('could not be fully updated');
  });

  it('lets other dialogs open meanwhile, and does not interrupt them', async () => {
    let finish = (_done: boolean) => {};
    let answer = (_connected: boolean) => {};
    const { dialogs, boxes, offline, notify, status } = setup(
      ['Update now', 'OK', 'Try to connect'],
      [],
      {
        updateNow: vi.fn(
          () => new Promise<boolean>((resolve) => (finish = resolve)),
        ),
        reconnect: vi.fn(
          () => new Promise<boolean>((resolve) => (answer = resolve)),
        ),
      },
    );
    const shown = dialogs.showCopy();
    await vi.waitFor(() => expect(offline.updateNow).toHaveBeenCalled());
    await dialogs.needsConnection();
    expect(boxes[1].message).toBe(OFFLINE_MESSAGE);

    // One of them is still open when the update ends.
    status.offline = true;
    const other = dialogs.review();
    await vi.waitFor(() => expect(offline.reconnect).toHaveBeenCalled());
    finish(true);
    await shown;
    expect(boxes).toHaveLength(3);
    expect(notify).toHaveBeenCalledOnce();
    answer(true);
    await other;
  });

  it('answers at once when there is no connection', async () => {
    const { dialogs, boxes, offline, status } = setup(['Update now'], [], {
      reconnect: vi.fn(async () => false),
    });
    status.offline = true;
    await dialogs.showCopy();
    expect(offline.updateNow).not.toHaveBeenCalled();
    expect(boxes[1]).toMatchObject({
      message: 'The offline copy can’t be updated while you’re offline',
      detail: 'It was last updated 5 min ago.',
    });
  });

  it('is not offered twice', async () => {
    const { dialogs, boxes, status } = setup([]);
    status.updating = true;
    await dialogs.showCopy();
    expect(boxes[0].buttons).not.toContain('Update now');
    expect(boxes[0].detail).toContain('It is being updated now.');
  });
});

describe('the status in the page', () => {
  it('explains what works offline, and can try to connect', async () => {
    const reconnect = vi.fn(async () => false);
    const { dialogs, boxes, status } = setup(
      ['Try to connect', 'Try to connect'],
      [],
      { reconnect },
    );
    Object.assign(status, { offline: true, waiting: 2 });
    reconnect.mockImplementationOnce(async () => false);
    reconnect.mockImplementationOnce(async () => true);
    await dialogs.review();
    expect(boxes).toMatchObject([
      {
        message: 'You’re offline',
        detail:
          'You can read and edit 12 notes. 2 changes are waiting and are sent when you’re connected.',
        buttons: ['OK', 'Try to connect'],
        defaultId: 0,
        cancelId: 0,
      },
      {
        message: 'You’re still offline',
        detail: 'Notesploy goes on trying by itself.',
      },
    ]);
  });

  it('does not blame the network when it is up', async () => {
    const { dialogs, boxes, status } = setup([]);
    Object.assign(status, { offline: true, networkUp: true, waiting: 1 });
    await dialogs.review();
    expect(boxes[0]).toMatchObject({
      message: 'Can’t reach Notesploy',
      detail:
        'You can read and edit 12 notes. 1 change is waiting and is sent when Notesploy can be reached.',
    });
  });

  it('asks nothing that cannot be carried out offline', async () => {
    const { dialogs, boxes, decks, status } = setup(
      [],
      [conflict],
      {},
      { hasWindow: true },
    );
    status.offline = true;
    await dialogs.review();
    expect(decks).toEqual([]);
    expect(boxes[0].detail).toContain(
      'You can choose between the two versions when you’re connected. Both are safe on this computer.',
    );

    const other = setup(
      ['Try to connect'],
      [conflict],
      {},
      { hasWindow: true },
    );
    other.status.offline = true;
    await other.dialogs.review();
    expect(other.decks).toHaveLength(1);
  });

  it('asks for the sign-in when that is why nothing could be sent', async () => {
    const { dialogs, boxes, status } = setup(['Try now'], [], {
      tryNow: vi.fn(async () => {
        Object.assign(status, {
          waiting: 0,
          nextTryAt: undefined,
          signInToSend: 2,
        });
        return false;
      }),
    });
    Object.assign(status, { waiting: 2, nextTryAt: NOW + MINUTE });
    await dialogs.review();
    expect(boxes).toHaveLength(2);
    expect(boxes[1]).toMatchObject({
      message: '2 changes have not been sent yet',
      detail:
        'They are safe and encrypted on this computer. Sign in to the same account to send them.',
    });
  });

  it('does not blame the network when only Notesploy is out of reach', async () => {
    const { dialogs, boxes, status } = setup([], [conflict]);
    Object.assign(status, { offline: true, networkUp: true });
    await dialogs.review();
    expect(boxes[0].message).toBe('Can’t reach Notesploy');
    expect(boxes[0].detail).toContain(
      'You can choose between the two versions when Notesploy can be reached.',
    );
  });

  it('tells about an update from the Settings page that ended out of sight', () => {
    const { dialogs, notify } = setup([]);
    dialogs.copyUpdated(true);
    dialogs.copyUpdated(false);
    expect(notify.mock.calls).toEqual([
      ['The offline copy is up to date', '12 notes are ready to read offline.'],
      [
        'The offline copy could not be fully updated',
        'Notesploy will try again by itself.',
      ],
    ]);
  });

  it('tells when something is tried again, and can do it now', async () => {
    const tryNow = vi.fn(async () => false);
    const { dialogs, boxes, status } = setup(['Try now', 'Try now'], [], {
      tryNow,
    });
    Object.assign(status, { waiting: 1, nextTryAt: NOW + 8 * MINUTE });
    tryNow.mockImplementationOnce(async () => {
      status.nextTryAt = NOW + MINUTE;
      return false;
    });
    tryNow.mockImplementationOnce(async () => true);
    await dialogs.review();
    expect(boxes).toMatchObject([
      {
        message: '1 change could not be sent yet',
        detail:
          'Notesploy had a problem. Your change is safe on this computer. Next try in 8 minutes.',
        buttons: ['OK', 'Try now'],
        defaultId: 0,
      },
      { detail: expect.stringContaining('Next try in a minute.') },
      { message: 'Your change has been sent' },
    ]);
  });

  it('asks for a sign-in when changes wait for one', async () => {
    const { dialogs, boxes, status } = setup([]);
    status.signInToSend = 3;
    await dialogs.review();
    expect(boxes[0]).toMatchObject({
      message: '3 changes have not been sent yet',
      detail: expect.stringContaining('Sign in to the same account'),
    });
  });

  it('opens the general dialog when there is nothing else to say', async () => {
    const { dialogs, boxes } = setup([]);
    await dialogs.review();
    expect(boxes[0].message).toBe('12 notes are available offline');
  });
});

describe('signing out', () => {
  it('goes on without a question when everything is sent', async () => {
    const { dialogs, boxes, offline } = setup([]);
    expect(await dialogs.maySignOut()).toBe(true);
    expect(boxes).toEqual([]);
    expect(offline.signingOut).toHaveBeenCalledOnce();
  });

  it('sends first what can be sent', async () => {
    const { dialogs, boxes, offline, status } = setup([]);
    status.waiting = 2;
    expect(await dialogs.maySignOut()).toBe(true);
    expect(offline.tryNow).toHaveBeenCalledWith(3_000);
    expect(boxes).toEqual([]);
  });

  it('asks when something has not been sent, and stays by default', async () => {
    const { dialogs, boxes, offline, status } = setup([], [conflict, refused]);
    Object.assign(status, { waiting: 1, offline: true });
    expect(await dialogs.maySignOut()).toBe(false);
    expect(boxes).toEqual([
      {
        message: '3 changes have not been sent yet',
        detail:
          'They stay encrypted on this computer and are only sent when you sign in to this account here again.',
        buttons: ['Stay signed in', 'Sign out anyway'],
        defaultId: 0,
        cancelId: 0,
      },
    ]);
    expect(offline.tryNow).not.toHaveBeenCalled();
    expect(offline.signingOut).not.toHaveBeenCalled();
  });

  it('can go on all the same, and asks once for two clicks', async () => {
    const { dialogs, boxes, offline } = setup(['Sign out anyway'], [conflict]);
    const both = [dialogs.maySignOut(), dialogs.maySignOut()];
    expect(await Promise.all(both)).toEqual([true, true]);
    expect(boxes).toHaveLength(1);
    expect(offline.signingOut).toHaveBeenCalled();
  });
});

describe('changes that need a decision', () => {
  it('are shown in the review window', async () => {
    const { dialogs, boxes, decks } = setup(
      [],
      [conflict, refused],
      {},
      { hasWindow: true },
    );
    await dialogs.review();
    expect(boxes).toEqual([]);
    expect(decks[0].ids()).toEqual(['edit', 'capture']);
  });

  it('are asked about in a box without it, and nothing happens by default', async () => {
    const { dialogs, boxes, offline, copyText } = setup(
      [],
      [conflict, refused],
    );
    await dialogs.review();
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({
      message: '“Tea” was changed in two places',
      defaultId: 0,
      cancelId: 0,
      buttons: [
        'Decide later',
        'Keep mine',
        'Keep the other',
        'Keep both',
        'Next',
      ],
    });
    expect(boxes[0].detail).toMatch(/^1 of 2\. /);
    expect(boxes[0].detail).toContain('My words');
    expect(boxes[0].detail).toContain('Other words');
    expect(offline.useMine).not.toHaveBeenCalled();
    expect(offline.giveUp).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
  });

  it.each([
    ['Keep mine', 'useMine'],
    ['Keep the other', 'keepOther'],
    ['Keep both', 'keepBoth'],
  ] as const)(
    '%s: leaves the clipboard alone and says what happened',
    async (button, method) => {
      const { dialogs, boxes, offline, copyText } = setup([button], [conflict]);
      await dialogs.review();
      expect(offline[method]).toHaveBeenCalledExactlyOnceWith('edit');
      expect(copyText).not.toHaveBeenCalled();
      expect(boxes).toHaveLength(2);
      expect(boxes[1].buttons).toEqual(['OK']);
    },
  );

  it('go on with the next one', async () => {
    const { dialogs, boxes, offline } = setup(
      ['Next', 'Copy and remove'],
      [conflict, refused],
    );
    await dialogs.review();
    expect(boxes[1].message).toBe(
      'You have used all your notes for this month',
    );
    expect(offline.giveUp).toHaveBeenCalledExactlyOnceWith('capture', 'mine');
    expect(boxes[2].message).toBe('The text is on the clipboard.');
  });

  it('keep both versions when the other one cannot be checked', async () => {
    const { dialogs, boxes, offline, copyText } = setup(
      ['Keep the other'],
      [conflict],
      { keepOther: vi.fn(async (): Promise<Decision> => 'unreachable') },
    );
    await dialogs.review();
    expect(offline.giveUp).not.toHaveBeenCalled();
    expect(copyText).not.toHaveBeenCalled();
    expect(boxes[1].detail).toContain(
      'Notesploy could not check the other version, so nothing was changed.',
    );
    expect(boxes[1].buttons).toContain('Keep mine');
  });

  it('put a refused edit on the clipboard before it is removed', async () => {
    const { dialogs, offline, copyText } = setup(
      ['Copy my text and remove it here'],
      [{ ...conflict, state: 'refused', reason: NOTE_GONE }],
    );
    await dialogs.review();
    expect(copyText).toHaveBeenCalledWith('My words');
    expect(copyText.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(offline.giveUp).mock.invocationCallOrder[0],
    );
  });

  it('show the other version again when it has changed meanwhile', async () => {
    const items: OutboxItem[] = [conflict];
    const { dialogs, boxes, copyText } = setup(
      ['Keep mine', 'Decide later'],
      items,
      {
        useMine: vi.fn(async (): Promise<Decision> => {
          items[0] = { ...conflict, otherText: 'Newer words' };
          return 'changed';
        }),
      },
    );
    await dialogs.review();
    expect(boxes).toHaveLength(2);
    expect(boxes[1].detail).toContain('There is a newer version now.');
    expect(boxes[1].detail).toContain('Newer words');
    expect(copyText).not.toHaveBeenCalled();
  });

  it('show the text of a note that turns out to be gone', async () => {
    const items: OutboxItem[] = [conflict];
    const { dialogs, boxes } = setup(['Keep mine'], items, {
      useMine: vi.fn(async (): Promise<Decision> => {
        items[0] = { ...conflict, state: 'refused', reason: NOTE_GONE };
        return 'gone';
      }),
    });
    await dialogs.review();
    expect(boxes[1].message).toBe('“Tea” is no longer in your Library');
    expect(boxes[1].buttons).toEqual([
      'Decide later',
      'Copy my text and remove it here',
    ]);
  });

  it('can be tried again, unless the note is gone', async () => {
    const edit = { ...conflict, state: 'refused' as const };
    const again = setup(['Try again'], [{ ...edit, reason: NOT_ACCEPTED }]);
    await again.dialogs.review();
    expect(again.offline.tryAgain).toHaveBeenCalledWith('edit');
  });

  it('can be copied from a box when they were not kept', async () => {
    const { dialogs, boxes, copyText, keep } = setup([
      'Versions not kept…',
      'Copy your version',
    ]);
    keep([{ ...conflict, state: 'kept', keptAt: NOW }]);
    await dialogs.showCopy();
    expect(copyText).toHaveBeenCalledExactlyOnceWith('My words');
    expect(boxes[2].detail).toContain('Your version is on the clipboard.');
  });
});

describe('texts', () => {
  it('formats sizes and ages', () => {
    expect(formatSize(1_000)).toBe('less than 1 MB');
    expect(formatSize(123.4 * 1024 * 1024)).toBe('123 MB');
    expect(formatAge(20_000)).toBe('just now');
    expect(formatAge(60 * 60_000)).toBe('1 hour ago');
    expect(formatAge(49 * 60 * 60_000)).toBe('2 days ago');
    expect(formatWait(-5)).toBe('a minute');
    expect(formatWait(8.4 * 60_000)).toBe('8 minutes');
    expect(formatWait(58 * 60_000)).toBe('58 minutes');
    expect(formatWait(61 * 60_000)).toBe('an hour');
    expect(formatWait(2 * 60 * 60_000)).toBe('2 hours');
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
