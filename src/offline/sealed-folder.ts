import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// A folder of encrypted files. Each folder has one random AES-256-GCM key, itself protected by the
// operating system (safeStorage). Every file is bound to its own name, so files that were changed
// or swapped on disk do not open: what comes back is what Notesploy wrote.

/** The operating system's key protection. main.ts passes Electron's safeStorage. */
export interface KeyVault {
  isAvailable(): Promise<boolean>;
  seal(text: string): Promise<Buffer>;
  open(sealed: Buffer): Promise<{ text: string; reseal: boolean }>;
}

export interface SealedFolder {
  /** Null when the file is missing or damaged. Rejects when it cannot be read just now. */
  read(name: string): Promise<Buffer | null>;
  /** Replaces the file in one step. `durable` waits until it has reached the disk. */
  write(name: string, data: Buffer, durable?: boolean): Promise<void>;
  remove(name: string): Promise<void>;
  names(): Promise<string[]>;
  /** Deletes everything (see deleteSealedFolder). Nothing can be read or written afterwards. */
  destroy(): Promise<void>;
}

const KEY_FILE = 'key';
// Left behind when a key could not be deleted: the folder must be, before anything reads it.
const DELETED_FILE = 'deleted';
// The key did not open at an earlier start.
const LOCKED_FILE = 'locked';
const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES;
const NAME = /^[a-z0-9-]{1,80}$/;
// Windows can refuse a file for a moment while a virus scanner or a backup has it open.
const ATTEMPTS = 5;

export function sealBytes(key: Buffer, name: string, data: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(name));
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
}

export function openBytes(
  key: Buffer,
  name: string,
  sealed: Buffer,
): Buffer | null {
  if (sealed.length < HEADER_BYTES || sealed[0] !== VERSION) return null;
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      sealed.subarray(1, 1 + IV_BYTES),
      { authTagLength: TAG_BYTES },
    );
    decipher.setAAD(Buffer.from(name));
    decipher.setAuthTag(sealed.subarray(1 + IV_BYTES, HEADER_BYTES));
    return Buffer.concat([
      decipher.update(sealed.subarray(HEADER_BYTES)),
      decipher.final(),
    ]);
  } catch {
    return null;
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

/** Tries again while another program is in the way. A missing file is an answer, not a delay. */
async function patiently<T>(job: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await job();
    } catch (error) {
      if (attempt >= ATTEMPTS || isMissing(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
    }
  }
}

/** Rejects when the folder cannot be listed now: "empty" would be a dangerous answer. */
async function list(dir: string): Promise<string[]> {
  try {
    return await patiently(() => fs.readdir(dir));
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

/**
 * Deletes a folder without needing its key. The key goes first, so the rest is unreadable even if
 * the clean-up is interrupted. Rejects when anything readable may be left.
 */
export async function deleteSealedFolder(dir: string): Promise<void> {
  const keyFile = path.join(dir, KEY_FILE);
  const remove = (file: string) =>
    patiently(() => fs.rm(file, { force: true }));
  let failure: unknown;
  try {
    await remove(keyFile);
  } catch (error) {
    // Held open by another program. A useless key does as well as none, and the mark makes the
    // next start finish the job.
    failure = error;
    await fs.writeFile(path.join(dir, DELETED_FILE), '').catch(() => {});
    await fs.writeFile(keyFile, randomBytes(64)).then(
      () => (failure = undefined),
      () => {},
    );
  }
  for (const name of await list(dir).catch(() => [])) {
    if (name === KEY_FILE || name === DELETED_FILE) continue;
    await remove(path.join(dir, name)).catch(() => {});
  }
  if (failure !== undefined) throw failure;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

async function replaceFile(target: string, data: Buffer, durable: boolean) {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    const file = await fs.open(temporary, 'w', 0o600);
    try {
      await file.writeFile(data);
      if (durable) await file.sync();
    } finally {
      await file.close();
    }
    await patiently(() => fs.rename(temporary, target));
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

export interface OpenSealedFolderOptions {
  dir: string;
  vault: KeyVault;
  /**
   * What to do when a key exists but does not open. 'reset' starts an empty folder: right for
   * anything that can be downloaded again. 'keep' leaves the files alone and returns null. When
   * the key still does not open at the next start, the folder is moved aside for a new one.
   */
  onLockedKey: 'reset' | 'keep';
  /** The folder was moved aside. Its files are still there, but cannot be read. */
  onSetAside?(newDir: string): void;
}

// Folders whose key did not open since the app started. The same answer again proves nothing.
const lockedNow = new Set<string>();

/** Returns null when nothing can be stored safely on this computer. */
export async function openSealedFolder({
  dir,
  vault,
  onLockedKey,
  onSetAside,
}: OpenSealedFolderOptions): Promise<SealedFolder | null> {
  if (!(await vault.isAvailable().catch(() => false))) return null;
  const file = (name: string) => path.join(dir, name);

  async function createKey(): Promise<Buffer> {
    const key = randomBytes(32);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await replaceFile(
      file(KEY_FILE),
      await vault.seal(key.toString('base64')),
      true,
    );
    return key;
  }

  async function startOver(): Promise<Buffer> {
    await deleteSealedFolder(dir);
    return createKey();
  }

  /**
   * A refused or locked key store may work again at the next start. One that was reset, or left
   * behind on another computer, never does, and nothing could be stored here again.
   */
  async function lockedKey(): Promise<Buffer | null> {
    if (onLockedKey === 'reset') return startOver();
    const names = await list(dir);
    const marked = names.includes(LOCKED_FILE);
    const files = names.filter(
      (name) =>
        name !== KEY_FILE && name !== LOCKED_FILE && !name.endsWith('.tmp'),
    );
    if (files.length === 0) return startOver();
    if (!marked || lockedNow.has(dir)) {
      lockedNow.add(dir);
      await fs.writeFile(file(LOCKED_FILE), '');
      return null;
    }
    const day = new Date().toISOString().slice(0, 10);
    const newDir = `${dir}-locked-${day}-${randomUUID().slice(0, 8)}`;
    await patiently(() => fs.rename(dir, newDir));
    onSetAside?.(newDir);
    return createKey();
  }

  async function loadKey(): Promise<Buffer | null> {
    if ((await list(dir)).includes(DELETED_FILE)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
    let sealed: Buffer;
    try {
      sealed = await patiently(() => fs.readFile(file(KEY_FILE)));
    } catch (error) {
      // Without its key, anything left in the folder is unreadable.
      return isMissing(error) ? startOver() : null;
    }
    let opened: { text: string; reseal: boolean };
    let key: Buffer;
    try {
      opened = await vault.open(sealed);
      key = Buffer.from(opened.text, 'base64');
      if (key.length !== 32) throw new Error('Unexpected key length.');
    } catch (error) {
      // Electron's words for a key store that is only locked right now. That proves nothing.
      if (/temporarily unavailable/i.test(String(error))) return null;
      return lockedKey();
    }
    await fs.rm(file(LOCKED_FILE), { force: true }).catch(() => {});
    if (opened.reseal) {
      // The old protection still works. The next start tries again.
      await vault
        .seal(opened.text)
        .then((again) => replaceFile(file(KEY_FILE), again, true))
        .catch(() => {});
    }
    return key;
  }

  const key = await loadKey().catch(() => null);
  if (!key) return null;
  let destroyed = false;
  // Half-written files from a crash. They were never part of the folder.
  for (const name of await list(dir).catch(() => [])) {
    if (name.endsWith('.tmp')) {
      await fs.rm(file(name), { force: true }).catch(() => {});
    }
  }

  function check(name: string) {
    if (!NAME.test(name) || name === KEY_FILE) {
      throw new Error('Unexpected file name.');
    }
  }

  return {
    async read(name) {
      check(name);
      if (destroyed) return null;
      let sealed: Buffer;
      try {
        sealed = await patiently(() => fs.readFile(file(name)));
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
      return destroyed ? null : openBytes(key, name, sealed);
    },
    async write(name, data, durable = false) {
      check(name);
      if (destroyed) throw new Error('The folder has been deleted.');
      await replaceFile(file(name), sealBytes(key, name, data), durable);
    },
    async remove(name) {
      check(name);
      await fs.rm(file(name), { force: true });
    },
    async names() {
      return (await list(dir)).filter(
        (name) => NAME.test(name) && name !== KEY_FILE,
      );
    },
    async destroy() {
      destroyed = true;
      key.fill(0);
      await deleteSealedFolder(dir);
    },
  };
}
