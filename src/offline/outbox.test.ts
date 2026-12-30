import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHANGED_IN_OTHER_WINDOW,
  createOutbox,
  type NoteEdit,
  type Outbox,
} from './outbox';
import {
  openSealedFolder,
  type KeyVault,
  type SealedFolder,
} from './sealed-folder';

const DAY = 24 * 60 * 60_000;
const DISK_FULL = Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });

let dir: string;
let time: number;
let vaultOpens: boolean;

const vault: KeyVault = {
  isAvailable: async () => true,
  seal: async (text) => Buffer.from(text),
  open: async (sealed) => {
    if (!vaultOpens) throw new Error('The key store is locked.');
    return { text: sealed.toString(), reseal: false };
  },
};

/** Starts the app: a new outbox on what is on disk. `change` puts something in between. */
async function start(
  change: (folder: SealedFolder) => SealedFolder = (f) => f,
) {
  const onChange = vi.fn();
  const outbox = createOutbox({
    openFolder: async () => {
      const folder = await openSealedFolder({
        dir,
        vault,
        onLockedKey: 'keep',
      });
      return folder && change(folder);
    },
    hash: (text) => `hash of ${text}`,
    now: () => time,
    onChange,
  });
  await outbox.open();
  return { outbox, onChange };
}

function type(
  outbox: Outbox,
  text: string,
  {
    owner = 'anna',
    noteId = 'n1',
    baseRevision = 5,
    from = undefined as string | undefined,
  } = {},
) {
  time += 1_000;
  return outbox.putNote({
    owner,
    threadId: 't1',
    noteId,
    baseRevision,
    text,
    attempted: [`hash of ${text}`],
    from: from && `hash of ${from}`,
  });
}

const capture = (outbox: Outbox, id: string, sourceUrl: string) =>
  outbox.putCapture({ id, owner: 'anna', mode: 'note', body: { sourceUrl } });

const texts = (outbox: Outbox, owner = 'anna') =>
  outbox
    .items(owner)
    .map((item) =>
      item.kind === 'note' ? item.text : `<${item.body.sourceUrl}>`,
    );

describe('createOutbox', () => {
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notesploy-outbox-'));
    time = Date.UTC(2026, 0, 10);
    vaultOpens = true;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('still has everything after a restart, down to the keys and revisions', async () => {
    const { outbox } = await start();
    await type(outbox, 'first');
    await type(outbox, 'second');
    await capture(outbox, 'key-1', 'https://example.com/a');
    await outbox.noteSaved('note:anna:n1', 'first', 6);
    await type(outbox, 'other note', { noteId: 'n2' });
    await outbox.setAside('note:anna:n2', 'conflict', 'why', 'their text');

    const { outbox: again } = await start();
    expect(again.items('anna')).toEqual(outbox.items('anna'));
    expect(again.ownSave('n1')).toEqual(outbox.ownSave('n1'));
    expect(texts(again)).toEqual([
      'second',
      '<https://example.com/a>',
      'other note',
    ]);
  });

  describe('with the same note open in two windows', () => {
    const notes = (outbox: Outbox) => outbox.items('anna') as NoteEdit[];

    it('goes on with one entry while each window has seen the other’s text', async () => {
      const { outbox } = await start();
      await type(outbox, 'a', { from: 'server' });
      await type(outbox, 'a b', { from: 'a' });
      await type(outbox, 'a b c', { from: 'a b' });
      expect(texts(outbox)).toEqual(['a b c']);
      expect(notes(outbox)[0].state).toBe('waiting');
    });

    it('keeps both texts when one has not', async () => {
      const { outbox } = await start();
      await type(outbox, 'from the first', { from: 'server' });
      await type(outbox, 'from the second', { from: 'server' });
      expect(notes(outbox)).toMatchObject([
        { text: 'from the first', state: 'waiting' },
        {
          text: 'from the second',
          state: 'conflict',
          reason: CHANGED_IN_OTHER_WINDOW,
          otherText: 'from the first',
        },
      ]);
    });

    it('asks once, however long both go on typing', async () => {
      const { outbox } = await start();
      await type(outbox, 'first', { from: 'server' });
      await type(outbox, 'second', { from: 'server' });
      await type(outbox, 'first, more', { from: 'first' });
      await type(outbox, 'second, more', { from: 'second' });
      // The first one has been sent meanwhile.
      await outbox.noteSaved('note:anna:n1', 'first, more', 6);
      await type(outbox, 'second, even more', { from: 'second, more' });
      expect(texts(outbox)).toEqual(['second, even more']);
      expect(notes(outbox)[0].state).toBe('conflict');
    });

    it('does not take what the other window saved for its own', async () => {
      const { outbox } = await start();
      await type(outbox, 'first', { from: 'server' });
      await outbox.noteSaved('note:anna:n1', 'first', 6);
      await type(outbox, 'second', { from: 'server' });
      // The sender then asks when the server has any other text than the one of revision 5.
      expect(notes(outbox)).toMatchObject([
        { text: 'second', state: 'waiting', retried: true },
      ]);
    });

    it('takes a text that the window has seen for its own', async () => {
      const { outbox } = await start();
      await type(outbox, 'first', { from: 'server' });
      await outbox.noteSaved('note:anna:n1', 'first', 6);
      await type(outbox, 'first, more', { from: 'first' });
      expect(notes(outbox)[0].retried).toBeUndefined();
    });
  });

  it('keeps one entry per note, with the revision it began with', async () => {
    const { outbox } = await start();
    await type(outbox, 'a');
    await type(outbox, 'a b');
    await type(outbox, 'a b c');
    expect(outbox.items('anna')).toEqual([
      expect.objectContaining({
        text: 'a b c',
        baseRevision: 5,
        // Any of these is the user's own when it turns up on the server.
        attempted: ['hash of a', 'hash of a b', 'hash of a b c'],
      }),
    ]);
  });

  it('keeps the accounts of a shared computer apart, even in the same note', async () => {
    const { outbox } = await start();
    await type(outbox, 'by Anna');
    await type(outbox, 'by Ben', { owner: 'ben' });
    expect(texts(outbox, 'anna')).toEqual(['by Anna']);
    expect(texts(outbox, 'ben')).toEqual(['by Ben']);
    expect(texts(outbox, 'carla')).toEqual([]);
  });

  it('saves a capture once when the page sends the same key again', async () => {
    const { outbox } = await start();
    await Promise.all([
      capture(outbox, 'key-1', 'https://example.com/a'),
      capture(outbox, 'key-1', 'https://example.com/a'),
    ]);
    expect(outbox.items('anna')).toHaveLength(1);
  });

  describe('open', () => {
    it('can be tried again after it failed, and then has everything', async () => {
      await type((await start()).outbox, 'typed on the train');
      let isBusy = true;
      const onChange = vi.fn();
      const outbox = createOutbox({
        openFolder: async () => {
          if (isBusy) throw new Error('EBUSY');
          return openSealedFolder({ dir, vault, onLockedKey: 'keep' });
        },
        hash: (text) => `hash of ${text}`,
        now: () => time,
        onChange,
      });
      await expect(outbox.open()).rejects.toThrow('EBUSY');
      isBusy = false;
      await Promise.all([outbox.open(), outbox.open()]);
      expect(texts(outbox)).toEqual(['typed on the train']);
      expect(onChange).toHaveBeenCalledTimes(1);
      // Open already: what has been typed since must not be read over.
      await type(outbox, 'typed later');
      await outbox.open();
      expect(texts(outbox)).toEqual(['typed later']);
    });
  });

  describe('when the disk does not cooperate', () => {
    it('refuses a change it cannot store, and shows only what is stored', async () => {
      let full = false;
      const { outbox, onChange } = await start((folder) => ({
        ...folder,
        write: async (...args) => {
          if (full) throw DISK_FULL;
          return folder.write(...args);
        },
      }));
      await type(outbox, 'stored');
      onChange.mockClear();

      full = true;
      await expect(type(outbox, 'not stored')).rejects.toThrow('ENOSPC');
      await expect(outbox.remove('note:anna:n1')).rejects.toThrow('ENOSPC');
      expect(texts(outbox)).toEqual(['stored']);
      expect(onChange).not.toHaveBeenCalled();

      // One failure must not block what comes after it.
      full = false;
      await type(outbox, 'stored later');
      expect(texts((await start()).outbox)).toEqual(['stored later']);
    });

    it('loses only the change whose write failed when several are under way', async () => {
      let writes = 0;
      const { outbox } = await start((folder) => ({
        ...folder,
        write: async (...args) => {
          if (++writes === 2) throw DISK_FULL;
          return folder.write(...args);
        },
      }));
      const results = await Promise.allSettled([
        type(outbox, 'edit'),
        capture(outbox, 'key-1', 'https://example.com/a'),
        capture(outbox, 'key-2', 'https://example.com/b'),
      ]);
      expect(results.map(({ status }) => status)).toEqual([
        'fulfilled',
        'rejected',
        'fulfilled',
      ]);
      const expected = ['edit', '<https://example.com/b>'];
      expect(texts(outbox)).toEqual(expected);
      expect(texts((await start()).outbox)).toEqual(expected);
    });

    it('says a change is kept only once it has reached the disk', async () => {
      const steps: string[] = [];
      const { outbox } = await start((folder) => ({
        ...folder,
        write: async (name, data, durable) => {
          await folder.write(name, data, durable);
          steps.push(durable ? 'on disk' : 'maybe on disk');
        },
      }));
      const kept = type(outbox, 'edit').then(() => steps.push('kept'));
      expect(outbox.items('anna')).toEqual([]);
      await kept;
      expect(steps).toEqual(['on disk', 'kept']);
    });

    it('stores nothing while the key store is locked, and has it all afterwards', async () => {
      await type((await start()).outbox, 'from before');
      vaultOpens = false;
      const { outbox } = await start();
      expect(outbox.canStore()).toBe(false);
      await expect(type(outbox, 'refused')).rejects.toThrow();

      vaultOpens = true;
      expect(texts((await start()).outbox)).toEqual(['from before']);
    });

    /** Makes one kind of file access fail, for as long as another program is in the way. */
    function block(
      method: 'readFile' | 'readdir',
      file: string,
      times: number,
    ) {
      const real = fs[method].bind(fs) as (...args: unknown[]) => unknown;
      let left = times;
      vi.spyOn(fs, method).mockImplementation((async (...args: unknown[]) => {
        if (path.basename(String(args[0])) === file && left-- > 0) {
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        }
        return real(...args);
      }) as never);
      // The pauses between tries.
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
        callback: () => void,
      ) => queueMicrotask(callback)) as never);
    }

    it('waits a moment for a list that a virus scanner holds open', async () => {
      await type((await start()).outbox, 'typed on the train');
      block('readFile', 'items', 2);
      expect(texts((await start()).outbox)).toEqual(['typed on the train']);
    });

    it('never replaces a list it could not read', async () => {
      await type((await start()).outbox, 'typed on the train');
      block('readFile', 'items', Infinity);
      const outbox = createOutbox({
        openFolder: () => openSealedFolder({ dir, vault, onLockedKey: 'keep' }),
        hash: (text) => `hash of ${text}`,
        now: () => time,
        onChange: () => {},
      });
      await expect(outbox.open()).rejects.toThrow('EBUSY');
      expect(outbox.canStore()).toBe(false);
      await expect(type(outbox, 'refused')).rejects.toThrow();
      // The file is free again: the next edit finds the list, and joins it.
      vi.restoreAllMocks();
      await type(outbox, 'typed later', { noteId: 'n2' });
      const both = ['typed on the train', 'typed later'];
      expect(texts((await start()).outbox)).toEqual(both);
    });

    it('never replaces a list in a folder it could not look into', async () => {
      await type((await start()).outbox, 'typed on the train', {
        noteId: 'n1',
      });
      block('readdir', path.basename(dir), Infinity);
      // Refusing everything is fine. Losing the old change is not.
      await start()
        .then(({ outbox }) => type(outbox, 'typed later', { noteId: 'n2' }))
        .catch(() => {});
      vi.restoreAllMocks();
      expect(texts((await start()).outbox)).toContain('typed on the train');
    });

    it.each([
      ['a newer version of the app', '{"format":2,"changes":["precious"]}'],
      ['a damaged disk', '{"format":1,"items":[{"text":"preci'],
    ])(
      'leaves a list from %s alone and starts one beside it',
      async (_from, list) => {
        const folder = await openSealedFolder({
          dir,
          vault,
          onLockedKey: 'keep',
        });
        await folder?.write('items', Buffer.from(list));
        await type((await start()).outbox, 'one');
        const { outbox } = await start();
        expect(texts(outbox)).toEqual(['one']);
        await type(outbox, 'two', { noteId: 'n2' });
        expect(texts((await start()).outbox)).toEqual(['one', 'two']);
        expect(await folder?.names()).toHaveLength(2);
        expect((await folder?.read('items'))?.toString()).toBe(list);
      },
    );
  });

  describe('decisions', () => {
    it('never lets a new edit replace text that waits for a decision', async () => {
      const { outbox } = await start();
      await type(outbox, 'mine 1');
      await outbox.setAside('note:anna:n1', 'conflict', 'why', 'theirs 1');
      await type(outbox, 'mine 2');
      await outbox.setAside('note:anna:n1', 'conflict', 'why', 'theirs 2');
      await type(outbox, 'mine 3');

      const items = outbox.items('anna') as NoteEdit[];
      expect(
        items.map(({ text, state, otherText }) => [text, state, otherText]),
      ).toEqual([
        ['mine 1', 'conflict', 'theirs 1'],
        ['mine 2', 'conflict', 'theirs 2'],
        ['mine 3', 'waiting', undefined],
      ]);

      // Deciding about one leaves the others alone.
      await outbox.remove(items[0].id);
      expect(texts(outbox)).toEqual(['mine 2', 'mine 3']);
    });

    it('asks once about a text that was typed on in the same editor', async () => {
      const { outbox } = await start();
      const typeOn = async (text: string, before: string[] = []) => {
        await outbox.putNote({
          owner: 'anna',
          threadId: 't1',
          noteId: 'n1',
          baseRevision: 5,
          text,
          // What the page has sent before (see TRIED_HEADER).
          attempted: [...before, text].map((one) => `hash of ${one}`),
        });
        await outbox.setAside('note:anna:n1', 'conflict', 'why', 'theirs');
      };
      await typeOn('mine');
      await typeOn('mine, longer', ['mine']);
      expect(texts(outbox)).toEqual(['mine, longer']);
      // Written after a reload, by a page that does not know the other text.
      time += 1_000;
      await typeOn('something else');
      expect(texts(outbox)).toEqual(['mine, longer', 'something else']);
    });

    it('sets the newest text aside, not the one the server was asked about', async () => {
      const { outbox } = await start();
      await type(outbox, 'sent');
      await Promise.all([
        type(outbox, 'sent and more'),
        outbox.setAside('note:anna:n1', 'conflict', 'why', 'theirs'),
      ]);
      expect(outbox.items('anna')).toEqual([
        expect.objectContaining({ text: 'sent and more', state: 'conflict' }),
      ]);
    });
  });

  describe('texts the user gave up', () => {
    const conflict = async () => {
      const { outbox } = await start();
      await type(outbox, 'mine');
      await outbox.setAside('note:anna:n1', 'conflict', 'why', 'theirs', 'Tea');
      return { outbox, id: outbox.items('anna')[0].id };
    };

    it('stay for 30 days, but neither wait nor need a decision', async () => {
      const { outbox, id } = await conflict();
      await outbox.giveUp(id, 'other');
      expect(outbox.items('anna')).toEqual([]);
      time += 30 * DAY - 1;
      const { outbox: later } = await start();
      expect(later.kept('anna')).toEqual([
        expect.objectContaining({
          state: 'kept',
          title: 'Tea',
          text: 'mine',
          otherText: 'theirs',
          gaveUp: 'other',
        }),
      ]);
      expect(later.kept('ben')).toEqual([]);
      time += 1;
      // Also while the app goes on running, and from the disk with the next change.
      expect(later.kept('anna')).toEqual([]);
      await capture(later, 'key', 'https://example.com/a');
      const stored = await fs.readFile(path.join(dir, 'items'));
      expect((await start()).outbox.kept('anna')).toEqual([]);
      expect(stored.length).toBeLessThan(500);
    });

    it('take the place of the question in one write', async () => {
      const { outbox, id } = await conflict();
      const seen = outbox.get(id) as NoteEdit;
      expect(await outbox.settle(seen, 'theirs', 'mine')).toBe(true);
      expect(outbox.items('anna')).toEqual([]);
      expect(outbox.kept('anna')).toMatchObject([
        { text: 'mine', otherText: 'theirs', gaveUp: 'mine', title: 'Tea' },
      ]);
    });

    it.each(['other', undefined] as const)(
      'leave text alone that was written since (%s)',
      async (gaveUp) => {
        const { outbox, id } = await conflict();
        const seen = outbox.get(id) as NoteEdit;
        await outbox.update<NoteEdit>(id, (item) => {
          item.text = 'mine, longer';
        });
        expect(await outbox.settle(seen, 'mine', gaveUp)).toBe(false);
        expect(outbox.items('anna')).toMatchObject([
          { id, state: 'conflict', text: 'mine, longer', otherText: 'mine' },
        ]);
        expect(outbox.kept('anna')).toHaveLength(gaveUp ? 1 : 0);
      },
    );

    it('keep the question when they cannot be written', async () => {
      let isFull = false;
      const { outbox } = await start((folder) => ({
        ...folder,
        write: async (...args) => {
          if (isFull) throw DISK_FULL;
          await folder.write(...args);
        },
      }));
      await type(outbox, 'mine');
      await outbox.setAside('note:anna:n1', 'conflict', 'why', 'theirs');
      const [{ id }] = outbox.items('anna');
      isFull = true;
      await expect(outbox.giveUp(id)).rejects.toThrow('ENOSPC');
      expect(outbox.items('anna')).toHaveLength(1);
      expect(outbox.kept('anna')).toEqual([]);
    });

    it('do not stand in the way of the same capture or a new edit', async () => {
      const { outbox } = await start();
      await capture(outbox, 'key', 'https://example.com/a');
      await outbox.setAside('key', 'refused', 'why');
      await outbox.giveUp('key');
      await capture(outbox, 'key', 'https://example.com/a');
      await type(outbox, 'new');
      expect(texts(outbox)).toEqual(['<https://example.com/a>', 'new']);
      expect(outbox.kept('anna')).toHaveLength(1);
    });

    it('are listed with the latest first', async () => {
      const { outbox } = await start();
      for (const key of ['one', 'two']) {
        await capture(outbox, key, `https://example.com/${key}`);
        time += 1_000;
        await outbox.giveUp(key);
      }
      expect(outbox.kept('anna')).toMatchObject([
        { body: { sourceUrl: 'https://example.com/two' } },
        { body: { sourceUrl: 'https://example.com/one' } },
      ]);
    });
  });

  it('makes everything due that waits, for one account', async () => {
    const { outbox } = await start();
    await capture(outbox, 'key', 'https://example.com/a');
    await type(outbox, 'Ben’s', { owner: 'ben' });
    for (const id of ['key', 'note:ben:n1']) {
      await outbox.update(id, (item) => {
        item.notBefore = time + DAY;
        item.attempts = 3;
      });
    }
    await outbox.makeDue('anna');
    expect(outbox.items('anna')[0].notBefore).toBeUndefined();
    expect(outbox.items('anna')[0].attempts).toBeUndefined();
    expect(outbox.items('ben')[0].attempts).toBe(3);
  });

  describe('what the server has', () => {
    it('takes an edit off the list only when that very text was saved', async () => {
      const { outbox } = await start();
      await type(outbox, 'sent');
      await type(outbox, 'sent and more');
      await outbox.noteSaved('note:anna:n1', 'sent', 6);
      expect(outbox.items('anna')).toEqual([
        expect.objectContaining({ text: 'sent and more', baseRevision: 6 }),
      ]);
      await outbox.noteSaved('note:anna:n1', 'sent and more', 7);
      expect(outbox.items('anna')).toEqual([]);
      expect(outbox.ownSave('n1')?.revision).toBe(7);
    });

    it('does not take an old page for newer than what the edit is based on', async () => {
      const { outbox } = await start();
      await type(outbox, 'sent');
      await type(outbox, 'sent and more');
      await outbox.noteSaved('note:anna:n1', 'sent', 6);
      // The page still names the revision it was loaded with.
      await type(outbox, 'sent and even more', { baseRevision: 5 });
      expect(outbox.items('anna')).toEqual([
        expect.objectContaining({ baseRevision: 6 }),
      ]);
    });

    it('leaves no list behind once there is nothing in it', async () => {
      const { outbox } = await start();
      await type(outbox, 'sent');
      await outbox.noteSaved('note:anna:n1', 'sent', 6);
      await start();
      expect(await fs.readdir(dir)).toContain('items');
      time += 2 * DAY;
      const { outbox: later } = await start();
      // So a key that is lost later protects nothing, and nobody is alarmed (sealed-folder.ts).
      expect(await fs.readdir(dir)).toEqual(['key']);
      await type(later, 'new');
      expect(texts((await start()).outbox)).toEqual(['new']);
    });

    it('forgets its own saves after a day, but not what is waiting', async () => {
      const { outbox } = await start();
      await type(outbox, 'sent');
      await outbox.noteSaved('note:anna:n1', 'sent', 6);
      await type(outbox, 'waiting');
      time += DAY - 2_000;
      expect((await start()).outbox.ownSave('n1')?.revision).toBe(6);
      time += 60 * DAY;
      const { outbox: later } = await start();
      expect(later.ownSave('n1')).toBeUndefined();
      expect(texts(later)).toEqual(['waiting']);
    });
  });
});
