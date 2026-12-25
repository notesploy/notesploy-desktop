import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileKey, LIBRARY_DOCUMENT, NOTE_ROUTE, noteKey } from './copy-keys';
import { createLocalCopy, type CopyOwner } from './local-copy';
import { encodeRouteData } from './router-data';
import {
  deleteSealedFolder,
  openSealedFolder,
  type KeyVault,
  type SealedFolder,
} from './sealed-folder';
import { createSync } from './sync';

const ORIGIN = 'https://app.notesploy.com';
const ID = '0b9f3c62-6a1e-4f0a-9d8e-2c1b7a5f4e30';
const OTHER_ID = '5d1f7a90-1c2b-4d3e-8f4a-5b6c7d8e9f01';
const NOTE = noteKey(ID);
const OTHER_NOTE = noteKey(OTHER_ID);

const ADA: CopyOwner = {
  id: 'user-ada',
  cookieHash: 'hash-of-adas-cookie',
  sessionExpiresAt: 2_000,
  confirmedAt: 1_000,
};
const BOB: CopyOwner = {
  id: 'user-bob',
  cookieHash: 'hash-of-bobs-cookie',
  sessionExpiresAt: 2_000,
  confirmedAt: 1_000,
};

const flip = (data: Buffer) => Buffer.from(data.map((byte) => byte ^ 0x5a));

// Stands in for safeStorage. The first byte says whether it is really a sealed key.
class FakeVault implements KeyVault {
  available = true;
  locked = false;

  async isAvailable() {
    return this.available;
  }

  async seal(text: string) {
    return Buffer.concat([Buffer.from([7]), flip(Buffer.from(text))]);
  }

  async open(sealed: Buffer) {
    if (this.locked || sealed[0] !== 7) throw new Error('Locked.');
    return { text: flip(sealed.subarray(1)).toString(), reseal: false };
  }
}

type Step =
  | 'open'
  | 'opened'
  | 'read'
  | 'has read'
  | 'write'
  | 'written'
  | 'remove'
  | 'destroy';

let root: string;
let dir: string;
let vault: FakeVault;
/** Called before and after everything the copy does on disk. */
let onStep: (step: Step, name: string) => Promise<void> | void;

function watched(folder: SealedFolder): SealedFolder {
  return {
    ...folder,
    async read(name) {
      await onStep('read', name);
      const body = await folder.read(name);
      await onStep('has read', name);
      return body;
    },
    async write(name, data, durable) {
      await onStep('write', name);
      await folder.write(name, data, durable);
      await onStep('written', name);
    },
    async remove(name) {
      await onStep('remove', name);
      await folder.remove(name);
    },
    async destroy() {
      await onStep('destroy', '');
      await folder.destroy();
    },
  };
}

/** A copy as it is right after the app has started: nothing is in memory yet. */
function start(origin = ORIGIN) {
  return createLocalCopy({
    origin,
    async openFolder() {
      await onStep('open', '');
      const folder = await openSealedFolder({
        dir,
        vault,
        onLockedKey: 'reset',
      });
      await onStep('opened', '');
      return folder && watched(folder);
    },
    deleteFolder: () => deleteSealedFolder(dir),
  });
}

async function restart(origin?: string) {
  const copy = start(origin);
  await copy.open();
  return copy;
}

/** Stops the copy at a step, once, until release() is called. */
function hold(step: Step, name?: string) {
  let release = () => {};
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  onStep = (current, file) => {
    if (current !== step || (name !== undefined && file !== name)) return;
    onStep = () => {};
    arrive();
    return held;
  };
  return { arrived, release };
}

const page = (text: string) => ({
  type: 'text/x-script',
  body: Buffer.from(text),
});

type Copy = ReturnType<typeof start>;

const text = async (copy: Copy, key: string) =>
  (await copy.read(key))?.body.toString() ?? null;

/** Ada's saved copy with one note. */
async function adasCopy(words = 'old') {
  const copy = await restart();
  await copy.setOwner(ADA);
  await copy.write(NOTE, page(words), 'v1');
  await copy.save();
  return copy;
}

const files = async () => (await fs.readdir(dir).catch(() => [])).sort();

/** The files that hold pages, without the key and the index. */
const contents = async () =>
  (await files()).filter((name) => name !== 'key' && name !== 'index');

const macrotask = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'notesploy-copy-'));
  dir = path.join(root, 'copy');
  vault = new FakeVault();
  onStep = () => {};
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

describe('the local copy', () => {
  it('has everything again after a restart', async () => {
    const copy = await restart();
    await copy.setOwner(ADA);
    const headers = { 'content-security-policy': "default-src 'self'" };
    const image = Buffer.from([0, 255, 10, 13, 128]);
    await copy.write(LIBRARY_DOCUMENT, { ...page('<html>'), headers }, 'b1:x');
    await copy.write(NOTE, page('Größe 👩‍🔬'), '3:monday');
    await copy.write(fileKey('/a.png'), { type: 'image/png', body: image });
    copy.setBuild({ version: 'b1', files: [fileKey('/a.png')] });
    copy.setSyncedAt(5_000);
    copy.rememberOpened(OTHER_ID);
    copy.rememberOpened(ID);
    copy.rememberOpened(OTHER_ID);
    await copy.save();

    const again = await restart();
    expect(again.owner()).toEqual(ADA);
    expect(again.build()).toEqual({ version: 'b1', files: ['file:/a.png'] });
    expect(again.opened()).toEqual([OTHER_ID, ID]);
    expect(again.tag(NOTE)).toBe('3:monday');
    expect(await text(again, NOTE)).toBe('Größe 👩‍🔬');
    expect((await again.read(LIBRARY_DOCUMENT))?.headers).toEqual(headers);
    const stored = await again.read(fileKey('/a.png'));
    expect(stored?.type).toBe('image/png');
    expect(stored?.body.equals(image)).toBe(true);
    expect(again.summary()).toEqual(copy.summary());
    expect(again.summary()).toMatchObject({ notes: 1, syncedAt: 5_000 });
  });

  it('never has text, titles, paths or the account readable on disk', async () => {
    const secrets = [
      'Mitochondria',
      'Exam plan',
      'collections/biology',
      ID,
      'notesploy.com',
      'text/x-script',
      'script-src',
      ADA.id,
      ADA.cookieHash,
      'user-bob',
    ];
    const seen: { name: string; body: Buffer }[] = [];
    const look = async () => {
      for (const name of await files()) {
        seen.push({ name, body: await fs.readFile(path.join(dir, name)) });
      }
    };
    // Files that are still being written are looked at too.
    const rename = fs.rename;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      await look();
      return rename(from, to);
    });

    const copy = await restart();
    await copy.setOwner(ADA);
    await copy.write(
      NOTE,
      {
        ...page('{"title":"Exam plan","text":"Mitochondria"}'),
        headers: { 'content-security-policy': 'script-src none' },
      },
      `3:${ID}`,
    );
    await copy.write('data:/library/collections/biology', page('Exam plan'));
    copy.rememberOpened(ID);
    await copy.save();
    await copy.write(NOTE, page('Mitochondria, edited'));
    await copy.save();
    await look();
    await copy.clear();
    await copy.setOwner(BOB);
    await look();

    expect(seen.length).toBeGreaterThan(20);
    for (const { name, body } of seen) {
      for (const secret of secrets) {
        const found =
          name.includes(secret) ||
          body.includes(secret) ||
          body.includes(Buffer.from(secret, 'utf16le')) ||
          body.includes(Buffer.from(secret).toString('hex'));
        expect(found, `${secret} in ${name}`).toBe(false);
      }
    }
  });

  it('stores nothing before the account is confirmed', async () => {
    const copy = await restart();
    await copy.write(NOTE, page('whose?'));
    expect(copy.has(NOTE)).toBe(false);
    expect(await contents()).toEqual([]);
  });

  it('keeps no file it has no use for', async () => {
    const copy = await adasCopy();
    await copy.write(NOTE, page('new'));
    await copy.write(OTHER_NOTE, page('other'));
    await copy.write('data:/follows', page('follows'));
    await copy.write('data:/guides', page('guides'));
    await copy.save();
    expect(await contents()).toHaveLength(4);
    await copy.remove('data:/follows');
    await copy.keepOnly(new Set([NOTE, 'data:/unknown']));
    await copy.save();
    expect(await contents()).toHaveLength(1);
    const again = await restart();
    expect(await text(again, NOTE)).toBe('new');
    expect(again.has(OTHER_NOTE)).toBe(false);
    expect(await contents()).toHaveLength(1);
  });

  it('starts empty for another address of the web app', async () => {
    await adasCopy();
    const copy = await restart('http://localhost:3000');
    expect(copy.owner()).toBeUndefined();
    expect(copy.has(NOTE)).toBe(false);
    expect(await contents()).toEqual([]);
  });

  it('works without a place to store anything', async () => {
    await adasCopy();
    const before = await files();
    vault.available = false;
    const copy = await restart();
    expect(copy.isOpen()).toBe(false);
    expect(copy.owner()).toBeUndefined();
    await copy.setOwner(ADA);
    await copy.write(NOTE, page('new'));
    await copy.save();
    expect(copy.has(NOTE)).toBe(false);
    expect(await copy.read(NOTE)).toBeNull();
    expect(await files()).toEqual(before);
    vault.available = true;
    expect(await text(await restart(), NOTE)).toBe('old');
  });

  it('starts over when its key is locked', async () => {
    await adasCopy();
    vault.locked = true;
    const copy = await restart();
    expect(copy.isOpen()).toBe(true);
    expect(copy.owner()).toBeUndefined();
    expect(await contents()).toEqual([]);
    vault.locked = false;
    await copy.setOwner(ADA);
    await copy.write(NOTE, page('downloaded again'));
    await copy.save();
    expect(await text(await restart(), NOTE)).toBe('downloaded again');
  });
});

describe('files changed on disk', () => {
  it('never shows one page in the place of another', async () => {
    const copy = await adasCopy();
    await copy.write(OTHER_NOTE, page('other'));
    await copy.write('data:/guides', page('guides'));
    await copy.save();
    const names = await contents();
    // Every file now has the contents of the next one.
    const bodies = await Promise.all(
      names.map((name) => fs.readFile(path.join(dir, name))),
    );
    for (const [index, name] of names.entries()) {
      const body = bodies[(index + 1) % bodies.length];
      await fs.writeFile(path.join(dir, name), body);
    }
    const again = await restart();
    for (const key of [NOTE, OTHER_NOTE, 'data:/guides']) {
      expect(await again.read(key)).toBeNull();
    }
  });

  it.each([
    ['cut short', (index: Buffer) => index.subarray(0, 40)],
    ['empty', () => Buffer.alloc(0)],
    ['changed', (index: Buffer) => Buffer.from([...index.reverse()])],
  ])('starts over when the index is %s', async (_how, damage) => {
    await adasCopy();
    const index = path.join(dir, 'index');
    await fs.writeFile(index, damage(await fs.readFile(index)));
    const copy = await restart();
    expect(copy.owner()).toBeUndefined();
    expect(copy.has(NOTE)).toBe(false);
    expect(await contents()).toEqual([]);
    await copy.setOwner(ADA);
    await copy.write(NOTE, page('downloaded again'));
    await copy.save();
    expect(await text(await restart(), NOTE)).toBe('downloaded again');
  });

  it('is not disturbed by files that are not its own', async () => {
    await adasCopy();
    await fs.writeFile(path.join(dir, 'Thumbs.db'), 'x');
    await fs.mkdir(path.join(dir, 'a-folder'));
    expect(await text(await restart(), NOTE)).toBe('old');
  });

  it('downloads a damaged note again', async () => {
    const body = encodeRouteData(NOTE_ROUTE, { title: 'Cells' });
    const answers: [prefix: string, body: string][] = [
      [
        '/api/threads?',
        JSON.stringify({
          items: [
            { id: ID, revision: 3, updatedAt: 'monday', status: 'ready' },
          ],
          nextCursor: null,
        }),
      ],
      [`/api/threads/${ID}/references`, '{}'],
      [`/library/t/${ID}.data`, body],
    ];
    const syncOnce = (copy: Copy) =>
      createSync({
        copy,
        hash: (value) => value,
        now: () => 1_000,
        async download(target) {
          const found = answers.find(([prefix]) => target.startsWith(prefix));
          return {
            status: found ? 200 : 404,
            type: 'application/json',
            body: Buffer.from(found?.[1] ?? ''),
            headers: {},
          };
        },
      }).run({ id: ADA.id, cookies: '' }, () => true);

    const copy = await restart();
    await copy.setOwner(ADA);
    await syncOnce(copy);
    expect(await text(copy, NOTE)).toBe(body);

    for (const name of await contents()) {
      await fs.writeFile(path.join(dir, name), '');
    }
    const again = await restart();
    expect(await again.read(NOTE)).toBeNull();
    await syncOnce(again);
    expect(await text(again, NOTE)).toBe(body);
  });
});

describe('a copy after a crash', () => {
  it('opens after a crash at any moment and has what it says it has', async () => {
    const moments: string[] = [];
    onStep = async () => {
      const moment = path.join(root, `moment-${moments.length}`);
      moments.push(moment);
      if ((await files()).length > 0) {
        await fs.cp(dir, moment, { recursive: true });
      }
    };
    const copy = await restart();
    await copy.setOwner(ADA);
    await copy.write(NOTE, page('one'), 'v1');
    await copy.save();
    await copy.write(OTHER_NOTE, page('two'), 'v1');
    await copy.save();
    await copy.clear();
    await copy.setOwner(BOB);
    onStep = () => {};
    expect(moments.length).toBeGreaterThan(15);

    for (const moment of moments) {
      dir = moment;
      const again = await restart();
      for (const [key, words] of [
        [NOTE, 'one'],
        [OTHER_NOTE, 'two'],
      ]) {
        if (!again.has(key)) continue;
        expect(again.owner()).toEqual(ADA);
        expect(await text(again, key)).toBe(words);
      }
      const kept = [NOTE, OTHER_NOTE].filter((key) => again.has(key));
      expect(await contents()).toHaveLength(kept.length);
      // It goes on from there.
      const owner = again.owner() ?? BOB;
      await again.setOwner(owner);
      await again.write('data:/guides', page('guides'));
      await again.save();
      expect(await text(await restart(), 'data:/guides')).toBe('guides');
    }
  }, 20_000);

  it('keeps the saved version when the crash comes during the next write', async () => {
    const copy = await adasCopy();
    const { arrived } = hold('written');
    void copy.write(NOTE, page('new'), 'v2');
    await arrived;
    const again = await restart();
    expect(again.tag(NOTE)).toBe('v1');
    expect(await text(again, NOTE)).toBe('old');
    expect(await contents()).toHaveLength(1);
  });

  it('still has a version of a page that was replaced before the crash', async () => {
    const copy = await adasCopy();
    await copy.write(NOTE, page('new'), 'v2');
    const again = await restart();
    expect(['old', 'new']).toContain(await text(again, NOTE));
  });
});

describe('writes that fail', () => {
  it('keeps the version it has when a new one cannot be written', async () => {
    const copy = await adasCopy();
    onStep = (step) => {
      if (step === 'write') throw new Error('Disk full.');
    };
    await expect(copy.write(NOTE, page('new'), 'v2')).rejects.toThrow();
    onStep = () => {};
    expect(copy.tag(NOTE)).toBe('v1');
    expect(await text(copy, NOTE)).toBe('old');
    await copy.save();
    expect(await text(await restart(), NOTE)).toBe('old');
  });

  it('saves the index the next time when it could not be written once', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const copy = await adasCopy();
    await copy.write(OTHER_NOTE, page('other'));
    onStep = (step, name) => {
      if (step === 'write' && name === 'index') throw new Error('Disk full.');
    };
    await copy.save();
    expect(log).toHaveBeenCalledTimes(1);
    expect((await restart()).has(OTHER_NOTE)).toBe(false);
    onStep = () => {};
    await copy.write(OTHER_NOTE, page('other'));
    await copy.save();
    expect(await text(await restart(), OTHER_NOTE)).toBe('other');
  });
});

describe('work at the same time', () => {
  it('keeps one whole version of a page written several times at once', async () => {
    const copy = await adasCopy();
    const versions = ['a', 'b', 'c', 'd'].map((n) => n.repeat(20_000));
    await Promise.all(
      versions.map((words) => copy.write(NOTE, page(words), words[0])),
    );
    await copy.save();
    for (const current of [copy, await restart()]) {
      const words = await text(current, NOTE);
      expect(versions).toContain(words);
      expect(current.tag(NOTE)).toBe(words?.[0]);
    }
    expect(await contents()).toHaveLength(1);
  });

  it('does not put an older version over a newer one', async () => {
    const copy = await adasCopy();
    const { arrived, release } = hold('write');
    const slow = copy.write(NOTE, page('before the edit'), 'v2');
    await arrived;
    await copy.write(NOTE, page('after the edit'), 'v3');
    release();
    await slow;
    expect(await text(copy, NOTE)).toBe('after the edit');
  });

  it('finds a page that is replaced while it is being read', async () => {
    const copy = await adasCopy();
    const { arrived, release } = hold('read');
    const reading = text(copy, NOTE);
    await arrived;
    await copy.write(NOTE, page('new'), 'v2');
    release();
    expect(['old', 'new']).toContain(await reading);
  });

  it('writes the index in order, with everything known at that moment', async () => {
    const copy = await adasCopy();
    const { arrived, release } = hold('write', 'index');
    copy.setSyncedAt(1);
    const first = copy.save();
    await arrived;
    await copy.write(OTHER_NOTE, page('other'));
    const second = copy.save();
    release();
    await Promise.all([first, second]);
    expect(await text(await restart(), OTHER_NOTE)).toBe('other');
  });
});

describe('wear on the disk', () => {
  /** The names of the files that were written. */
  function writes() {
    const names: string[] = [];
    onStep = (step, name) => void (step === 'write' && names.push(name));
    return names;
  }

  it('writes the index only when there is news in it', async () => {
    const copy = await adasCopy();
    const written = writes();
    await copy.save();
    // Confirmed every few minutes, all day long.
    for (let hour = 1; hour < 24; hour++) {
      await copy.setOwner({ ...ADA, confirmedAt: 1_000 + hour * 3_600_000 });
    }
    expect(written).toEqual([]);
    const later = { ...ADA, confirmedAt: 1_000 + 25 * 3_600_000 };
    await copy.setOwner(later);
    expect(written).toEqual(['index']);
    expect((await restart()).owner()).toEqual(later);
    // This one matters at the very next start.
    await copy.setOwner({ ...later, endedAt: 5 });
    expect((await restart()).owner()?.endedAt).toBe(5);
  });

  it('writes a note that is being typed into its own file, and nothing else', async () => {
    const copy = await adasCopy();
    const before = await files();
    const written = writes();
    for (const words of ['new', 'new and', 'new and longer']) {
      await copy.updateBody(NOTE, Buffer.from(words));
      await copy.save();
    }
    expect(written).toHaveLength(3);
    expect(written).not.toContain('index');
    expect(await files()).toEqual(before);
    expect(copy.summary().bytes).toBe('new and longer'.length);
    // The next sync has to look at it again.
    expect(copy.tag(NOTE)).toBeUndefined();
    // Even when the app is killed now.
    expect(await text(await restart(), NOTE)).toBe('new and longer');
  });

  it('does not let a page that was asked for earlier undo it', async () => {
    const copy = await adasCopy();
    const ticket = copy.ticket();
    await copy.updateBody(NOTE, Buffer.from('new'));
    await copy.write(NOTE, page('from before'), 'v1', ticket);
    await copy.updateBody(NOTE, Buffer.from('from before'), ticket);
    expect(await text(copy, NOTE)).toBe('new');
    await copy.write(NOTE, page('newest'), 'v2');
    await copy.save();
    expect(await text(await restart(), NOTE)).toBe('newest');
    expect(await contents()).toHaveLength(1);
  });

  it('ends with the newest text when several arrive at once', async () => {
    const copy = await adasCopy();
    const { arrived, release } = hold('write');
    const first = copy.updateBody(NOTE, Buffer.from('new'));
    await arrived;
    const second = copy.updateBody(NOTE, Buffer.from('newest'));
    await macrotask();
    release();
    await Promise.all([first, second]);
    expect(await text(await restart(), NOTE)).toBe('newest');
  });

  it('keeps no old text when the file cannot be replaced', async () => {
    const copy = await adasCopy();
    onStep = (step) => {
      if (step === 'write') throw new Error('EPERM');
    };
    await copy.updateBody(NOTE, Buffer.from('new'));
    onStep = () => {};
    expect(copy.has(NOTE)).toBe(false);
    await copy.save();
    expect((await restart()).has(NOTE)).toBe(false);
  });

  it('brings nothing back when the copy is cleared meanwhile', async () => {
    const copy = await adasCopy();
    const { arrived, release } = hold('write');
    const writing = copy.updateBody(NOTE, Buffer.from('new')).catch(() => {});
    await arrived;
    const clearing = copy.clear();
    release();
    await Promise.all([writing, clearing]);
    expect(await contents()).toEqual([]);
    await copy.updateBody(NOTE, Buffer.from('new'));
    expect(copy.has(NOTE)).toBe(false);
  });
});

describe('another account', () => {
  it('cannot take over a copy that was not cleared', async () => {
    const copy = await adasCopy();
    await expect(copy.setOwner(BOB)).rejects.toThrow();
    expect(copy.owner()).toEqual(ADA);
    const again = await restart();
    expect(again.owner()).toEqual(ADA);
    await expect(again.setOwner(BOB)).rejects.toThrow();
  });

  it('finds nothing of the one before, in memory or on disk', async () => {
    const copy = await adasCopy();
    copy.setBuild({ version: 'b1', files: [] });
    copy.setSyncedAt(1);
    copy.rememberOpened(ID);
    await copy.save();
    const before = await files();
    await copy.clear();
    expect(await files()).toEqual([]);
    await copy.setOwner(BOB);
    for (const current of [copy, await restart()]) {
      expect(current.owner()).toEqual(BOB);
      expect(current.has(NOTE)).toBe(false);
      expect(await current.read(NOTE)).toBeNull();
      expect(current.build()).toBeUndefined();
      expect(current.opened()).toEqual([]);
      expect(current.summary()).toEqual({ notes: 0, bytes: 0 });
    }
    const after = await contents();
    expect(before.filter((name) => after.includes(name))).toEqual([]);
  });

  it('is not the same account signing in again', async () => {
    const copy = await adasCopy();
    const again = { ...ADA, cookieHash: 'next', sessionExpiresAt: 9_000 };
    await copy.setOwner(again);
    const later = await restart();
    expect(later.owner()).toEqual(again);
    expect(await text(later, NOTE)).toBe('old');
  });
});

describe('clearing the copy', () => {
  it.each(['write', 'written'] as const)(
    'is not undone by a page that was being stored (%s)',
    async (step) => {
      const copy = await adasCopy();
      const { arrived, release } = hold(step);
      const writing = copy.write(OTHER_NOTE, page('adas')).catch(() => {});
      await arrived;
      const cleared = copy.generation();
      await copy.clear();
      expect(copy.generation()).not.toBe(cleared);
      await copy.setOwner(BOB);
      release();
      await writing;
      expect(copy.has(OTHER_NOTE)).toBe(false);
      expect(await files()).toEqual(['index', 'key']);
      await copy.save();
      const again = await restart();
      expect(again.owner()).toEqual(BOB);
      expect(again.has(OTHER_NOTE)).toBe(false);
    },
  );

  it('is not undone by a save that was under way or still to come', async () => {
    const copy = await adasCopy();
    const { arrived, release } = hold('write', 'index');
    copy.setSyncedAt(1);
    const saving = [copy.save(), copy.save()];
    await arrived;
    const clearing = copy.clear();
    saving.push(copy.save());
    release();
    await Promise.all([...saving, clearing]);
    expect(await files()).toEqual([]);
    const again = await restart();
    expect(again.owner()).toBeUndefined();
    expect(again.has(NOTE)).toBe(false);
  });

  it('can be asked for twice at once', async () => {
    const copy = await adasCopy();
    await Promise.all([copy.clear(), copy.clear()]);
    expect(await files()).toEqual([]);
    await copy.setOwner(BOB);
    await copy.write(NOTE, page('bobs'));
    await copy.save();
    expect(await text(await restart(), NOTE)).toBe('bobs');
  });

  it('gives nothing to a read that was under way', async () => {
    const copy = await adasCopy();
    const { arrived, release } = hold('has read');
    const reading = copy.read(NOTE);
    await arrived;
    await copy.clear();
    release();
    expect(await reading).toBeNull();
  });

  it('is not undone by the copy being opened', async () => {
    await adasCopy();
    const copy = start();
    const { arrived, release } = hold('opened');
    const opening = copy.open();
    await arrived;
    const clearing = copy.clear();
    release();
    await Promise.all([opening, clearing]);
    expect(copy.owner()).toBeUndefined();
    expect(copy.has(NOTE)).toBe(false);
    expect((await restart()).owner()).toBeUndefined();
  });

  it('is not undone by a sign-in that was being confirmed', async () => {
    const copy = await restart();
    // As after a sign-out: the folder is opened again when an account is confirmed.
    await copy.clear();
    const { arrived, release } = hold('opened');
    const confirming = copy.setOwner(ADA).catch(() => {});
    await arrived;
    const clearing = copy.clear();
    release();
    await Promise.all([confirming, clearing]);
    expect(copy.owner()).toBeUndefined();
    expect((await restart()).owner()).toBeUndefined();
  });

  it('lets the next account in while the deletion is still going on', async () => {
    const copy = await adasCopy();
    const { arrived, release } = hold('destroy');
    const clearing = copy.clear();
    await arrived;
    let opened = false;
    onStep = (step) => {
      opened ||= step === 'open';
    };
    const confirming = copy.setOwner(BOB);
    await macrotask();
    // It may also wait for the deletion. Then there is nothing to wait for here.
    if (opened) await confirming;
    release();
    await Promise.all([confirming, clearing]);

    await copy.write(NOTE, page('bobs')).catch(() => {});
    await copy.save();
    const again = await restart();
    expect(again.owner()).toEqual(BOB);
    expect(await text(again, NOTE)).toBe('bobs');
  });

  it('is not undone by one file that cannot be deleted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const copy = await adasCopy();
    const busy = Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    const { rm } = fs;
    vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      if (String(target).endsWith('key')) throw busy;
      return rm(target, options);
    });
    await copy.clear();
    vi.restoreAllMocks();
    const again = await restart();
    expect(again.owner()).toBeUndefined();
    expect(again.has(NOTE)).toBe(false);
  });

  it('also deletes a copy that could not be opened', async () => {
    await adasCopy();
    vault.available = false;
    const copy = await restart();
    await copy.clear();
    vault.available = true;
    const again = await restart();
    expect(again.owner()).toBeUndefined();
    expect(again.has(NOTE)).toBe(false);
  });
});
