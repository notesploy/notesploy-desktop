import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutbox } from './outbox';
import {
  openBytes,
  openSealedFolder,
  sealBytes,
  type KeyVault,
} from './sealed-folder';

const NOTE = 'Mitochondria are the powerhouse of the cell.';
const POLICIES = ['reset', 'keep'] as const;

// Stands in for safeStorage. `protection` is the current way of sealing; older ones still open,
// but ask to be sealed again.
class FakeVault implements KeyVault {
  available = true;
  locked = false;
  canSeal = true;
  protection = 1;

  private secret(protection: number) {
    return createHash('sha256').update(`vault ${protection}`).digest();
  }

  async isAvailable() {
    return this.available;
  }

  async seal(text: string) {
    if (!this.canSeal) throw new Error('The key store is busy.');
    const secret = this.secret(this.protection);
    const sealed = sealBytes(secret, 'vault', Buffer.from(text));
    return Buffer.concat([Buffer.from([this.protection]), sealed]);
  }

  async open(sealed: Buffer) {
    const protection = sealed[0] ?? 0;
    const text = this.locked
      ? null
      : openBytes(this.secret(protection), 'vault', sealed.subarray(1));
    if (!text) throw new Error('The key does not open.');
    return {
      text: text.toString(),
      reseal: protection !== this.protection,
    };
  }
}

const failure = (code: string) => Object.assign(new Error(code), { code });

let root: string;
let dir: string;
let vault: FakeVault;

const open = (onLockedKey: 'reset' | 'keep' = 'reset') =>
  openSealedFolder({ dir, vault, onLockedKey });

async function mustOpen(onLockedKey: 'reset' | 'keep' = 'reset') {
  const folder = await open(onLockedKey);
  if (!folder) throw new Error('The folder did not open.');
  return folder;
}

const text = async (reading: Promise<Buffer | null>) =>
  (await reading)?.toString() ?? null;

/** Everything on disk, by name. */
async function onDisk(folder = dir) {
  const names = await fs.readdir(folder).catch(() => []);
  const files: Record<string, string> = {};
  for (const name of names) {
    const body = await fs.readFile(path.join(folder, name));
    files[name] = body.toString('base64');
  }
  return files;
}

/** Stops the next rename until release() is called. */
function holdRename() {
  const rename = fs.rename;
  let release = () => {};
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  vi.spyOn(fs, 'rename').mockImplementationOnce(async (from, to) => {
    arrive();
    await held;
    return rename(from, to);
  });
  return { arrived, release };
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'notesploy-sealed-'));
  dir = path.join(root, 'folder');
  vault = new FakeVault();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

describe('a sealed folder', () => {
  it('gives back exactly what was written, also after a restart', async () => {
    const files: Record<string, Buffer> = {
      note: Buffer.from('Größe, 日本語 and 👩‍🔬\n'),
      image: Buffer.from([0, 255, 13, 10, 0, 26, 128]),
      empty: Buffer.alloc(0),
      large: Buffer.alloc(300_000, 'page '),
    };
    const first = await mustOpen();
    for (const [name, body] of Object.entries(files)) {
      await first.write(name, body);
    }
    for (const folder of [first, await mustOpen()]) {
      for (const [name, body] of Object.entries(files)) {
        expect((await folder.read(name))?.equals(body)).toBe(true);
      }
      expect((await folder.names()).sort()).toEqual(Object.keys(files).sort());
      expect(await folder.read('unknown')).toBeNull();
    }
  });

  it('never has plain text on disk, not even in a file that is half done', async () => {
    const folder = await mustOpen();
    const seen: Buffer[] = [];
    const rename = fs.rename;
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      seen.push(await fs.readFile(from));
      return rename(from, to);
    });
    await folder.write('note', Buffer.from(NOTE), true);
    await folder.write('note', Buffer.from(`${NOTE} Edited.`));
    for (const body of Object.values(await onDisk())) {
      seen.push(Buffer.from(body, 'base64'));
    }
    expect(seen).toHaveLength(4);
    for (const body of seen) {
      expect(body.includes(NOTE)).toBe(false);
      expect(body.includes('Mitochondria')).toBe(false);
    }
  });

  it('writes the same text differently every time', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from(NOTE));
    const before = (await onDisk()).note;
    await folder.write('note', Buffer.from(NOTE));
    expect((await onDisk()).note).not.toBe(before);
  });

  it('does not open a file with any byte changed', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from('tiny'));
    const file = path.join(dir, 'note');
    const good = await fs.readFile(file);
    for (let index = 0; index < good.length; index++) {
      const bad = Buffer.from(good);
      bad[index] ^= 1;
      await fs.writeFile(file, bad);
      expect(await folder.read('note'), `byte ${index}`).toBeNull();
    }
    await fs.writeFile(file, good);
    expect(await text(folder.read('note'))).toBe('tiny');
  });

  it('does not open a file that was cut short or made longer', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from('tiny'));
    const file = path.join(dir, 'note');
    const good = await fs.readFile(file);
    for (let length = 0; length < good.length; length++) {
      await fs.writeFile(file, good.subarray(0, length));
      expect(await folder.read('note'), `${length} bytes`).toBeNull();
    }
    await fs.writeFile(file, Buffer.concat([good, Buffer.from([0])]));
    expect(await folder.read('note')).toBeNull();
    // What a power cut can leave: the right size, but never filled in.
    await fs.writeFile(file, Buffer.alloc(good.length));
    expect(await folder.read('note')).toBeNull();
  });

  it('does not open a file under the name of another one', async () => {
    const folder = await mustOpen();
    await folder.write('mine', Buffer.from('mine'));
    await folder.write('theirs', Buffer.from('theirs'));
    await fs.rename(path.join(dir, 'mine'), path.join(root, 'aside'));
    await fs.rename(path.join(dir, 'theirs'), path.join(dir, 'mine'));
    await fs.rename(path.join(root, 'aside'), path.join(dir, 'theirs'));
    expect(await folder.read('mine')).toBeNull();
    expect(await folder.read('theirs')).toBeNull();
  });

  it('does not open a file that came from another folder', async () => {
    const other = await openSealedFolder({
      dir: path.join(root, 'other'),
      vault,
      onLockedKey: 'reset',
    });
    const folder = await mustOpen();
    await other?.write('note', Buffer.from(NOTE));
    await folder.write('note', Buffer.from('ours'));
    await fs.copyFile(path.join(root, 'other', 'note'), path.join(dir, 'note'));
    expect(await folder.read('note')).toBeNull();
  });

  it.each(['key', '', '..', '../out', 'a/b', 'a\\b', 'note.tmp', 'C:x'])(
    'refuses the file name %j',
    async (name) => {
      const folder = await mustOpen();
      await folder.write('note', Buffer.from(NOTE));
      const before = await onDisk();
      await expect(folder.write(name, Buffer.from('x'))).rejects.toThrow();
      await expect(folder.read(name)).rejects.toThrow();
      await expect(folder.remove(name)).rejects.toThrow();
      expect(await onDisk()).toEqual(before);
      expect(await fs.readdir(root)).toEqual(['folder']);
    },
  );
});

describe('the key of a sealed folder', () => {
  it.each(POLICIES)(
    'leaves everything alone while the vault is not available (%s)',
    async (policy) => {
      await (await mustOpen(policy)).write('note', Buffer.from(NOTE));
      const before = await onDisk();
      vault.available = false;
      expect(await open(policy)).toBeNull();
      vi.spyOn(vault, 'isAvailable').mockRejectedValueOnce(new Error('No bus'));
      expect(await open(policy)).toBeNull();
      expect(await onDisk()).toEqual(before);
      vault.available = true;
      expect(await text((await mustOpen(policy)).read('note'))).toBe(NOTE);
    },
  );

  it('creates nothing when the vault is not available', async () => {
    vault.available = false;
    expect(await open()).toBeNull();
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('starts an empty folder when a locked key may be reset', async () => {
    await (await mustOpen('reset')).write('note', Buffer.from(NOTE));
    const oldNote = await fs.readFile(path.join(dir, 'note'));
    vault.locked = true;
    const folder = await mustOpen('reset');
    expect(await folder.names()).toEqual([]);
    expect(await folder.read('note')).toBeNull();
    // The new key has nothing to do with the old one.
    await fs.writeFile(path.join(dir, 'note'), oldNote);
    expect(await folder.read('note')).toBeNull();

    await folder.write('note', Buffer.from('new'));
    vault.locked = false;
    expect(await text((await mustOpen('reset')).read('note'))).toBe('new');
  });

  it('touches nothing when a locked key must be kept', async () => {
    await (await mustOpen('keep')).write('note', Buffer.from(NOTE), true);
    const before = await onDisk();
    vault.locked = true;
    // However often it is tried before the app is started again.
    for (let tries = 0; tries < 3; tries++) {
      expect(await open('keep')).toBeNull();
      expect(await onDisk()).toEqual({ ...before, locked: expect.anything() });
    }
    // The next start can open it again.
    vault.locked = false;
    const folder = await mustOpen('keep');
    expect(await text(folder.read('note'))).toBe(NOTE);
    expect(await onDisk()).toEqual(before);
  });

  it('starts over at once when a locked key protects nothing', async () => {
    await mustOpen('keep');
    vault.locked = true;
    await open('keep');
    vault.locked = false;
    const folder = await mustOpen('keep');
    await folder.write('note', Buffer.from(NOTE));
    expect(await text((await mustOpen('keep')).read('note'))).toBe(NOTE);
  });

  it('moves a folder aside whose key does not open at the next start either', async () => {
    await (await mustOpen('keep')).write('note', Buffer.from(NOTE), true);
    const before = await onDisk();
    // As after a reset of the key store: old keys never open again, new ones work.
    await fs.writeFile(path.join(dir, 'key'), Buffer.alloc(60, 9));
    expect(await open('keep')).toBeNull();

    vi.resetModules();
    const restarted = await import('./sealed-folder');
    const onSetAside = vi.fn<(newDir: string) => void>();
    const folder = await restarted.openSealedFolder({
      dir,
      vault,
      onLockedKey: 'keep',
      onSetAside,
    });
    expect(await folder?.names()).toEqual([]);
    await folder?.write('note', Buffer.from('new'));
    expect(await text((await mustOpen('keep')).read('note'))).toBe('new');
    // Nothing is deleted: the old files are beside it, and the user is told where.
    expect(onSetAside).toHaveBeenCalledTimes(1);
    const [newDir] = onSetAside.mock.calls[0];
    expect(path.dirname(newDir)).toBe(path.dirname(dir));
    expect((await onDisk(newDir)).note).toEqual(before.note);
  });

  it.each(POLICIES)(
    'changes nothing while the key store is only locked for the moment (%s)',
    async (policy) => {
      await (await mustOpen(policy)).write('note', Buffer.from(NOTE), true);
      const before = await onDisk();
      // Electron's own words.
      const wait = new Error(
        'safeStorage.decryptStringAsync is temporarily unavailable. Please try again.',
      );
      vi.spyOn(vault, 'open').mockRejectedValueOnce(wait);
      expect(await open(policy)).toBeNull();
      expect(await onDisk()).toEqual(before);
      expect(await text((await mustOpen(policy)).read('note'))).toBe(NOTE);
    },
  );

  it('treats a damaged key like a locked one', async () => {
    const damage: ((key: Buffer) => Buffer | Promise<Buffer>)[] = [
      () => Buffer.alloc(0),
      (key) => key.subarray(0, key.length - 1),
      (key) => Buffer.alloc(key.length),
      // Opens, but into something that is not a key.
      () => vault.seal(Buffer.alloc(16, 1).toString('base64')),
      () => vault.seal(''),
    ];
    for (const change of damage) {
      await (await mustOpen('keep')).write('note', Buffer.from(NOTE));
      const file = path.join(dir, 'key');
      const good = await fs.readFile(file);
      await fs.writeFile(file, await change(good));
      const before = await onDisk();
      expect(await open('keep')).toBeNull();
      expect(await onDisk()).toEqual({ ...before, locked: expect.anything() });

      const folder = await mustOpen('reset');
      expect(await folder.names()).toEqual([]);
      await folder.write('note', Buffer.from('new'));
      expect(await text((await mustOpen('reset')).read('note'))).toBe('new');
    }
  });

  it.each(POLICIES)(
    'starts again when the key is missing (%s)',
    async (policy) => {
      await (await mustOpen(policy)).write('note', Buffer.from(NOTE));
      await fs.rm(path.join(dir, 'key'));
      const folder = await mustOpen(policy);
      expect(await folder.names()).toEqual([]);
      await folder.write('note', Buffer.from('new'));
      expect(await text((await mustOpen(policy)).read('note'))).toBe('new');
    },
  );

  it.each(POLICIES)(
    'deletes nothing when the key cannot be read right now (%s)',
    async (policy) => {
      await (await mustOpen(policy)).write('note', Buffer.from(NOTE));
      const before = await onDisk();
      vi.spyOn(fs, 'readFile').mockRejectedValue(failure('EBUSY'));
      expect(await open(policy)).toBeNull();
      vi.restoreAllMocks();
      expect(await onDisk()).toEqual(before);
      expect(await text((await mustOpen(policy)).read('note'))).toBe(NOTE);
    },
  );

  it('renews the protection of the key without losing the files', async () => {
    await (await mustOpen('keep')).write('note', Buffer.from(NOTE));
    vault.protection = 2;
    expect(await text((await mustOpen('keep')).read('note'))).toBe(NOTE);
    expect((await fs.readFile(path.join(dir, 'key')))[0]).toBe(2);
    expect(await text((await mustOpen('keep')).read('note'))).toBe(NOTE);
  });

  it('still opens after a crash in the middle of renewing the key', async () => {
    await (await mustOpen('keep')).write('note', Buffer.from(NOTE));
    vault.protection = 2;
    const half = (await vault.seal('half a key')).subarray(0, 20);
    await fs.writeFile(path.join(dir, 'key.1234.tmp'), half);
    expect(await text((await mustOpen('keep')).read('note'))).toBe(NOTE);
    expect(Object.keys(await onDisk()).sort()).toEqual(['key', 'note']);
  });

  it('keeps the files when the key opens but cannot be sealed again', async () => {
    await (await mustOpen('reset')).write('note', Buffer.from(NOTE));
    vault.protection = 2;
    vault.canSeal = false;
    await open('reset');
    vault.canSeal = true;
    expect(await text((await mustOpen('reset')).read('note'))).toBe(NOTE);
  });

  it('opens when the new protection of the key cannot be written', async () => {
    await (await mustOpen('keep')).write('note', Buffer.from(NOTE));
    vault.protection = 2;
    vi.spyOn(fs, 'open').mockRejectedValueOnce(failure('ENOSPC'));
    const folder = await open('keep');
    expect(folder && (await text(folder.read('note')))).toBe(NOTE);
  });

  it('stores nothing when no key can be made, and works once one can', async () => {
    vault.canSeal = false;
    expect(await open()).toBeNull();
    expect(await onDisk()).toEqual({});
    vault.canSeal = true;
    await (await mustOpen()).write('note', Buffer.from(NOTE));
    expect(await text((await mustOpen()).read('note'))).toBe(NOTE);
  });
});

describe('writing to a sealed folder', () => {
  it('ignores and deletes what a crash left half written', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from(NOTE));
    const sealed = await fs.readFile(path.join(dir, 'note'));
    await fs.writeFile(path.join(dir, 'note.1.tmp'), sealed.subarray(0, 12));
    await fs.writeFile(path.join(dir, 'other.2.tmp'), '');
    const again = await mustOpen();
    expect(await again.names()).toEqual(['note']);
    expect(await text(again.read('note'))).toBe(NOTE);
  });

  it('starts normally after a crash while the first key was written', async () => {
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'key.1.tmp'), 'half');
    const folder = await mustOpen('keep');
    await folder.write('note', Buffer.from(NOTE));
    expect(Object.keys(await onDisk()).sort()).toEqual(['key', 'note']);
  });

  it('opens even when a leftover cannot be deleted right now', async () => {
    await (await mustOpen('keep')).write('note', Buffer.from(NOTE));
    await fs.writeFile(path.join(dir, 'note.1.tmp'), 'half');
    vi.spyOn(fs, 'rm').mockRejectedValueOnce(failure('EBUSY'));
    const folder = await open('keep');
    expect(folder && (await text(folder.read('note')))).toBe(NOTE);
  });

  it('keeps the old version when the new one cannot be put in place', async () => {
    // The pauses between the attempts are not what is tested here.
    vi.stubGlobal('setTimeout', (callback: () => void) =>
      setImmediate(callback),
    );
    const folder = await mustOpen();
    await folder.write('note', Buffer.from('old'));
    const rename = vi.spyOn(fs, 'rename').mockRejectedValue(failure('EPERM'));
    await expect(folder.write('note', Buffer.from('new'))).rejects.toThrow(
      'EPERM',
    );
    rename.mockRestore();
    expect(await text(folder.read('note'))).toBe('old');
    expect(await folder.names()).toEqual(['note']);
  });

  it('gets past a virus scanner that blocks a file for a moment', async () => {
    vi.stubGlobal('setTimeout', (callback: () => void) =>
      setImmediate(callback),
    );
    const folder = await mustOpen();
    await folder.write('note', Buffer.from('old'));
    vi.spyOn(fs, 'rename')
      .mockRejectedValueOnce(failure('EPERM'))
      .mockRejectedValueOnce(failure('EBUSY'))
      .mockRejectedValueOnce(failure('EACCES'));
    await folder.write('note', Buffer.from('new'));
    expect(await text(folder.read('note'))).toBe('new');
    expect(await folder.names()).toEqual(['note']);
  });

  it('keeps the old version when the disk is full', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from('old'));
    const openFile = fs.open;
    vi.spyOn(fs, 'open').mockImplementationOnce(async (...args) => {
      const file = await openFile(...args);
      const writeFile = file.writeFile.bind(file);
      file.writeFile = async () => {
        await writeFile('part');
        throw failure('ENOSPC');
      };
      return file;
    });
    await expect(
      folder.write('note', Buffer.from('new'), true),
    ).rejects.toThrow('ENOSPC');
    expect(await text(folder.read('note'))).toBe('old');
    expect(await folder.names()).toEqual(['note']);
  });

  it('has a durable write on the disk before it replaces the old version', async () => {
    const folder = await mustOpen();
    const steps: string[] = [];
    const openFile = fs.open;
    const rename = fs.rename;
    vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const file = await openFile(...args);
      const sync = file.sync.bind(file);
      file.sync = async () => {
        await sync();
        steps.push('on disk');
      };
      return file;
    });
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      steps.push('replaced');
      return rename(from, to);
    });
    await folder.write('note', Buffer.from(NOTE), true);
    expect(steps).toEqual(['on disk', 'replaced']);
  });

  it('ends with one whole version when a file is written several times at once', async () => {
    const folder = await mustOpen();
    const versions = ['1', '2', '3'].map((n) => n.repeat(5_000));
    await Promise.all(
      versions.map((version) => folder.write('note', Buffer.from(version))),
    );
    expect(versions).toContain(await text(folder.read('note')));
    expect(await folder.names()).toEqual(['note']);
  });

  it('does not lose unsent edits when their file is blocked at the start', async () => {
    const outbox = () =>
      createOutbox({
        openFolder: () => open('keep'),
        hash: (text) => text,
        now: () => 0,
        onChange: () => {},
      });
    const edit = (noteId: string, words: string) => ({
      owner: 'ada',
      threadId: 'thread',
      noteId,
      baseRevision: 1,
      text: words,
      attempted: [],
    });
    const first = outbox();
    await first.open();
    await first.putNote(edit('one', NOTE));

    const readFile = fs.readFile;
    const blocked = vi.spyOn(fs, 'readFile');
    blocked.mockImplementation((async (
      ...args: Parameters<typeof readFile>
    ) => {
      if (String(args[0]).endsWith('items')) throw failure('EBUSY');
      return readFile(...args);
    }) as typeof readFile);
    const second = outbox();
    await second.open().catch(() => {});
    blocked.mockRestore();
    // Refusing this edit would be fine: the page then keeps saying "Not saved".
    await second.putNote(edit('two', 'Another edit')).catch(() => {});

    const third = outbox();
    await third.open();
    expect(third.items('ada')).toContainEqual(
      expect.objectContaining({ noteId: 'one', text: NOTE }),
    );
  });
});

describe('destroying a sealed folder', () => {
  it('leaves nothing on disk and nothing that can still be used', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from(NOTE));
    await folder.destroy();
    expect(await fs.readdir(root)).toEqual([]);
    expect(await folder.read('note')).toBeNull();
    expect(await folder.names()).toEqual([]);
    await expect(folder.write('note', Buffer.from(NOTE))).rejects.toThrow();
    await folder.remove('note');
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('is not undone by a write that was under way', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from('old'));
    const { arrived, release } = holdRename();
    const writing = folder.write('note', Buffer.from(NOTE)).then(
      () => 'written',
      () => 'refused',
    );
    await arrived;
    await folder.destroy();
    release();
    expect(await writing).toBe('refused');
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('is complete when many writes are under way', async () => {
    const folder = await mustOpen();
    const writes = Array.from({ length: 20 }, (_, n) =>
      folder.write(`note-${n}`, Buffer.alloc(20_000, NOTE)),
    );
    const settled = Promise.allSettled(writes);
    await folder.destroy();
    await settled;
    const again = await mustOpen();
    expect(await again.names()).toEqual([]);
  });

  it('makes the files unreadable even when it is interrupted', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from(NOTE));
    const rm = fs.rm;
    vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      // Stopped right after the first file it deletes, which must be the key.
      if (!String(target).endsWith('key')) throw failure('EBUSY');
      return rm(target, options);
    });
    await folder.destroy().catch(() => {});
    vi.restoreAllMocks();
    expect(Object.keys(await onDisk())).toEqual(['note']);
    expect(await folder.read('note')).toBeNull();

    // The next start clears away the rest, with either policy.
    const again = await mustOpen('keep');
    expect(await again.names()).toEqual([]);
  });

  it('gives a new folder in the same place a new key', async () => {
    const folder = await mustOpen();
    await folder.write('note', Buffer.from(NOTE));
    const oldNote = await fs.readFile(path.join(dir, 'note'));
    await folder.destroy();
    const again = await mustOpen();
    await fs.writeFile(path.join(dir, 'note'), oldNote);
    expect(await again.read('note')).toBeNull();
    // The old one cannot reach into the new one.
    await expect(folder.write('note', Buffer.from('x'))).rejects.toThrow();
    expect(await folder.read('note')).toBeNull();
  });
});
