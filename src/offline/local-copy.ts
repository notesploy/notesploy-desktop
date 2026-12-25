import { randomUUID } from 'node:crypto';
import type { SealedFolder } from './sealed-folder';

// The encrypted copy of the signed-in account's pages, notes, images and app files. It always
// belongs to exactly one account; opening it for another one starts from nothing.

/** Who the copy belongs to, as last confirmed by the server. */
export interface CopyOwner {
  id: string;
  /** Hash of the session cookie, never the cookie itself. */
  cookieHash: string;
  sessionExpiresAt: number;
  confirmedAt: number;
  /** When the server first said that this sign-in is over, before its own end. */
  endedAt?: number;
}

export interface StoredFile {
  type: string;
  body: Buffer;
  /** Security headers of a page, sent again with it. */
  headers?: Record<string, string>;
}

interface Entry {
  file: string;
  type: string;
  size: number;
  headers?: Record<string, string>;
  /** Changes when the server has a newer version. */
  tag?: string;
}

export interface BuildInfo {
  version: string;
  files: string[];
}

interface Index {
  format: 1;
  origin: string;
  owner?: CopyOwner;
  build?: BuildInfo;
  /** Notes opened on this computer, newest first. */
  opened: string[];
  syncedAt?: number;
  entries: Record<string, Entry>;
}

export interface CopySummary {
  notes: number;
  bytes: number;
  syncedAt?: number;
}

const INDEX_FILE = 'index';
const OPENED_LIMIT = 60;
// The account is confirmed every few minutes, and that alone is not worth writing the index for.
// How old the confirmation on disk may get; it counts towards the 30 days of reading offline.
const CONFIRMED_WITHIN_MS = 24 * 60 * 60_000;

export interface LocalCopyOptions {
  origin: string;
  /** Opens the folder, creating it when needed. Null when nothing can be stored safely. */
  openFolder(): Promise<SealedFolder | null>;
  /** Deletes the folder, also when it could not be opened. */
  deleteFolder(): Promise<void>;
}

function readIndex(raw: Buffer | null, origin: string): Index | null {
  if (!raw) return null;
  try {
    const index = JSON.parse(raw.toString('utf8')) as Index;
    return index.format === 1 && index.origin === origin ? index : null;
  } catch {
    return null;
  }
}

export function createLocalCopy({
  origin,
  openFolder,
  deleteFolder,
}: LocalCopyOptions) {
  const emptyIndex = (): Index => ({
    format: 1,
    origin,
    opened: [],
    entries: {},
  });
  let folder: SealedFolder | null = null;
  let index = emptyIndex();
  // Raised by clear(). Work that began before it must not bring anything back.
  let generation = 0;
  // Files the index no longer names. They go once that index is on disk: until then, a crash
  // would leave the old index pointing at files that are gone.
  let replaced: string[] = [];
  // Writes of the same page can overlap. The one that began last wins.
  let lastWrite = 0;
  const written = new Map<string, number>();
  let updating: Promise<void> = Promise.resolve();
  // The index names every file and is written as a whole, so only when there is news in it.
  let changed = false;
  let savedOwner: CopyOwner | undefined;

  // Opening, deleting and saving the index happen one after another.
  let turn: Promise<unknown> = Promise.resolve();
  function inTurn<T>(job: () => Promise<T>): Promise<T> {
    const result = turn.then(job);
    turn = result.catch(() => {});
    return result;
  }

  /** Rejects when the index cannot be read now. An empty one must never take its place. */
  async function load(started: number): Promise<void> {
    if (folder) return;
    const opened = await openFolder();
    const raw = await opened?.read(INDEX_FILE);
    // Cleared meanwhile. The deletion is next in turn and takes this folder with it.
    if (!opened || started !== generation) return;
    const names = new Set(await opened.names());
    if (started !== generation) return;
    folder = opened;
    index = readIndex(raw ?? null, origin) ?? emptyIndex();
    savedOwner = index.owner;
    for (const [key, entry] of Object.entries(index.entries)) {
      if (!names.has(entry.file)) forget(key);
    }
    // Files a crash left behind: written, but never entered in the index.
    const used = new Set(
      Object.values(index.entries).map((entry) => entry.file),
    );
    for (const name of names) {
      if (name === INDEX_FILE || used.has(name)) continue;
      await opened.remove(name).catch(() => {});
    }
  }

  function open(): Promise<void> {
    const started = generation;
    return inTurn(() => load(started));
  }

  /** Writes the index as it is when its turn comes, then removes what it no longer names. */
  function save(): Promise<void> {
    const started = generation;
    return inTurn(async () => {
      if (!folder || started !== generation || !changed) return;
      const target = folder;
      const old = replaced;
      const { owner } = index;
      replaced = [];
      changed = false;
      try {
        await target.write(
          INDEX_FILE,
          Buffer.from(JSON.stringify(index)),
          true,
        );
      } catch (error) {
        if (started === generation) {
          replaced.push(...old);
          changed = true;
        }
        console.error(
          'Could not save the offline copy:',
          error instanceof Error ? error.message : String(error),
        );
        return;
      }
      if (started === generation) savedOwner = owner;
      for (const file of old) await target.remove(file).catch(() => {});
    });
  }

  /** Takes a page out of the index. The next sync downloads it again if it still exists. */
  function forget(key: string): void {
    const entry = index.entries[key];
    if (!entry) return;
    changed = true;
    delete index.entries[key];
    replaced.push(entry.file);
    // A version of the app with a file missing is not complete any more.
    if (index.build?.files.includes(key)) index.build = undefined;
  }

  async function read(key: string): Promise<StoredFile | null> {
    const started = generation;
    for (;;) {
      const entry = index.entries[key];
      if (!entry || !folder) return null;
      let body: Buffer | null;
      try {
        body = await folder.read(entry.file);
      } catch {
        // Another program has the file open. It may well work the next time.
        return null;
      }
      if (started !== generation) return null;
      if (body) return { type: entry.type, body, headers: entry.headers };
      // Replaced while it was being read: the new version is there. Otherwise it is damaged.
      if (index.entries[key] === entry) {
        forget(key);
        return null;
      }
    }
  }

  return {
    open,
    save,
    read,
    isOpen: () => folder !== null,
    has: (key: string) => key in index.entries,
    tag: (key: string) => index.entries[key]?.tag,
    owner: () => index.owner,
    build: () => index.build,
    opened: () => index.opened,
    generation: () => generation,

    /** Take one before a download, so a slow answer never replaces what was stored meanwhile. */
    ticket: () => ++lastWrite,

    /** The previous version stays on disk until save() has recorded the new one. */
    async write(
      key: string,
      { type, body, headers }: StoredFile,
      tag?: string,
      ticket?: number,
    ): Promise<void> {
      const started = generation;
      const number = ticket ?? ++lastWrite;
      if (!folder || !index.owner) return;
      const target = folder;
      const file = randomUUID();
      await target.write(file, body);
      if (started !== generation || number < (written.get(key) ?? 0)) {
        await target.remove(file).catch(() => {});
        return;
      }
      written.set(key, number);
      const previous = index.entries[key];
      if (previous) replaced.push(previous.file);
      index.entries[key] = { file, type, size: body.length, tag, headers };
      changed = true;
    },

    /**
     * Puts new data into a page that is here already, in its own file. While someone types, a note
     * is saved every second, and the index does not have to be written for that: the tag on disk
     * is the old one, so after a restart the next sync reads the page again.
     */
    updateBody(key: string, body: Buffer, ticket?: number): Promise<void> {
      const started = generation;
      const number = ticket ?? ++lastWrite;
      const job = async () => {
        const entry = index.entries[key];
        if (!folder || !entry || started !== generation) return;
        if (number < (written.get(key) ?? 0)) return;
        // From here on, anything that was asked for earlier is out of date.
        written.set(key, number);
        const target = folder;
        const updated = await target.write(entry.file, body).then(
          () => true,
          () => false,
        );
        if (started !== generation) {
          await target.remove(entry.file).catch(() => {});
        } else if (updated) {
          entry.size = body.length;
          entry.tag = undefined;
        } else if (index.entries[key] === entry) {
          // An old text is worse than none: typing there would undo the new one.
          forget(key);
        }
      };
      // One after another, so the newest is also the one that stays.
      const result = updating.then(job);
      updating = result;
      return result;
    },

    async remove(key: string): Promise<void> {
      written.set(key, ++lastWrite);
      forget(key);
    },

    /** Drops everything the last sync did not name. */
    async keepOnly(keys: ReadonlySet<string>): Promise<void> {
      for (const key of Object.keys(index.entries)) {
        if (!keys.has(key)) forget(key);
      }
    },

    setBuild(build: BuildInfo): void {
      index.build = build;
      changed = true;
    },

    setSyncedAt(time: number): void {
      index.syncedAt = time;
      changed = true;
    },

    /** Notes opened here stay available offline even when they are older than the newest ones. */
    rememberOpened(noteId: string): void {
      if (index.opened[0] === noteId) return;
      index.opened = [
        noteId,
        ...index.opened.filter((id) => id !== noteId),
      ].slice(0, OPENED_LIMIT);
      changed = true;
    },

    /** The note no longer exists. */
    forgetOpened(noteId: string): void {
      index.opened = index.opened.filter((id) => id !== noteId);
      changed = true;
    },

    /** Confirms the account. A different account must be cleared first. */
    async setOwner(owner: CopyOwner): Promise<void> {
      const started = generation;
      await inTurn(async () => {
        // Without a folder there is no copy, but the account is known all the same.
        await load(started).catch(() => {});
        if (started !== generation) {
          throw new Error('The offline copy was deleted meanwhile.');
        }
        if (index.owner && index.owner.id !== owner.id) {
          throw new Error('The offline copy belongs to another account.');
        }
        index.owner = owner;
        const isKnown =
          savedOwner !== undefined &&
          savedOwner.cookieHash === owner.cookieHash &&
          savedOwner.sessionExpiresAt === owner.sessionExpiresAt &&
          savedOwner.endedAt === owner.endedAt &&
          Math.abs(owner.confirmedAt - savedOwner.confirmedAt) <
            CONFIRMED_WITHIN_MS;
        if (!isKnown) changed = true;
      });
      await save();
    },

    /** Deletes the copy, its key first. Nothing is readable from the moment this is called. */
    clear(): Promise<void> {
      generation++;
      const old = folder;
      folder = null;
      index = emptyIndex();
      replaced = [];
      changed = false;
      savedOwner = undefined;
      written.clear();
      return inTurn(async () => {
        try {
          await (old ? old.destroy() : deleteFolder());
        } catch (error) {
          console.error(
            'Could not delete the offline copy:',
            error instanceof Error ? error.message : String(error),
          );
        }
      });
    },

    summary(): CopySummary {
      const entries = Object.entries(index.entries);
      return {
        notes: entries.filter(([key]) => key.startsWith('data:/library/t/'))
          .length,
        bytes: entries.reduce((sum, [, entry]) => sum + entry.size, 0),
        syncedAt: index.syncedAt,
      };
    },
  };
}

export type LocalCopy = ReturnType<typeof createLocalCopy>;
