import { randomUUID } from 'node:crypto';
import type { SealedFolder } from './sealed-folder';

// Changes made while Notesploy could not be reached, kept encrypted on disk until the server has
// them. Every item belongs to the account that made it and is only ever sent for that account.

/**
 * 'waiting' is sent on its own. 'conflict' and 'refused' need a decision from the user. 'kept' is
 * decided: a text the user gave up stays for KEPT_MS, in case that was a mistake. It is never sent,
 * and it is in kept(), not in items().
 */
export type ItemState = 'waiting' | 'conflict' | 'refused' | 'kept';

interface ItemBase {
  id: string;
  owner: string;
  queuedAt: number;
  state: ItemState;
  /** Why the server refused it, in words for the user. */
  reason?: string;
  /** How often the server failed on this item. */
  attempts?: number;
  /** Not before this time, after such a failure. */
  notBefore?: number;
  /** Since when it needs a decision. */
  setAsideAt?: number;
  /** When the user gave it up. */
  keptAt?: number;
}

export interface NoteEdit extends ItemBase {
  kind: 'note';
  threadId: string;
  noteId: string;
  /** The revision the edit was made on. The server refuses it when the note has moved on. */
  baseRevision: number;
  text: string;
  /** Hashes of our own texts that may have reached the server. Finding one there is no conflict. */
  attempted: string[];
  /** The other version, kept when the edit turned out to be in conflict with it. */
  otherText?: string;
  /** Sent again by the user after it had been set aside, so there may be newer text by now. */
  retried?: boolean;
  /** In conflict with a text from another window of this app. */
  otherWindow?: true;
  /** Whether the other version was written in this app. Only for telling the user where it is from. */
  isOtherFromHere?: boolean;
  /** The title of the note, once it is known. */
  title?: string;
  /** Which version the user gave up, when the state is 'kept'. Both texts are still here. */
  gaveUp?: GivenUp;
}

/** `text`, `otherText`, or both, because the note itself is gone. */
export type GivenUp = 'mine' | 'other' | 'both';

/** `id` is the idempotency key, so sending twice within a day saves once. */
export interface Capture extends ItemBase {
  kind: 'capture';
  /** 'note' makes notes from the source; 'bookmark' only keeps the link. */
  mode: 'note' | 'bookmark';
  /** The exact request body. It must not change between attempts. */
  body: Record<string, string>;
  /** Add the new note to this Space once it is saved. */
  spaceId?: string;
  /** When the first attempt with an unknown result was made. */
  uncertainSince?: number;
}

export type OutboxItem = NoteEdit | Capture;

/** The note revision our own last save produced, so it is not mistaken for another device's. */
interface OwnSave {
  revision: number;
  at: number;
  /** Of the text that was saved. */
  hash?: string;
}

interface Contents {
  format: 1;
  items: OutboxItem[];
  saves: Record<string, OwnSave>;
}

export const CHANGED_IN_OTHER_WINDOW =
  'This note was also changed in another window.';

const FILE = /^items(?:-|$)/;
const SAVES_KEPT_MS = 24 * 60 * 60_000;
/** How long a text that the user gave up can be copied. */
export const KEPT_MS = 30 * 24 * 60 * 60_000;
const TEXTS_REMEMBERED = 20;

export function addAttempts(item: NoteEdit, hashes: readonly string[]): void {
  const all = new Set([...item.attempted, ...hashes]);
  item.attempted = [...all].slice(-TEXTS_REMEMBERED);
}

function parse(raw: Buffer | null): Contents | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw.toString('utf8')) as Contents;
    return saved.format === 1 ? saved : null;
  } catch {
    return null;
  }
}

export interface OutboxOptions {
  openFolder(): Promise<SealedFolder | null>;
  hash(text: string): string;
  now(): number;
  onChange(): void;
}

export function createOutbox({
  openFolder,
  hash,
  now,
  onChange,
}: OutboxOptions) {
  let folder: SealedFolder | null = null;
  let contents: Contents = { format: 1, items: [], saves: {} };
  let writing: Promise<unknown> = Promise.resolve();
  let opening: Promise<void> | undefined;
  let file = 'items';

  const isStillKept = ({ state, keptAt }: OutboxItem) =>
    state !== 'kept' || now() - (keptAt ?? 0) < KEPT_MS;

  /**
   * Applies a change and resolves once it is on disk. When it cannot be written the change is
   * undone and this rejects, so nobody is told that something is safe when it is not.
   */
  function commit(change: (draft: Contents) => void): Promise<void> {
    const run = async () => {
      // Another program may have been in the way when the app started.
      if (!folder) await open().catch(() => {});
      if (!folder) throw new Error('Nothing can be stored on this computer.');
      const draft = structuredClone(contents);
      draft.items = draft.items.filter(isStillKept);
      change(draft);
      await folder.write(file, Buffer.from(JSON.stringify(draft)), true);
      contents = draft;
      onChange();
    };
    const result = writing.then(run);
    writing = result.catch(() => {});
    return result;
  }

  async function load(): Promise<void> {
    const opened = await openFolder();
    if (!opened) return;
    // Rejects when a file cannot be read now. Then nothing is stored either: a new list must
    // never take the place of changes that are only out of reach.
    const names = (await opened.names()).filter((name) => FILE.test(name));
    let found = false;
    for (const name of names) {
      const saved = parse(await opened.read(name));
      if (!saved || found) continue;
      found = true;
      file = name;
      contents = saved;
    }
    // A damaged list, or one from a newer version, is left alone beside the new one.
    if (!found && names.length > 0) file = `items-${randomUUID()}`;
    contents.items = contents.items.filter(isStillKept);
    for (const [noteId, save] of Object.entries(contents.saves)) {
      if (now() - save.at > SAVES_KEPT_MS) delete contents.saves[noteId];
    }
    // A folder with nothing in it can start over without a word when its key is lost. Before
    // anybody can write here: this must not delete a new edit.
    const isEmpty =
      contents.items.length === 0 && Object.keys(contents.saves).length === 0;
    if (found && isEmpty) await opened.remove(file).catch(() => {});
    folder = opened;
    onChange();
  }

  function open(): Promise<void> {
    if (folder) return Promise.resolve();
    opening ??= load().finally(() => {
      opening = undefined;
    });
    return opening;
  }

  return {
    /** Can be called again after it failed. Does nothing once the list is open. */
    open,

    canStore: () => folder !== null,
    /** What waits to be sent or needs a decision. */
    items: (owner: string): readonly OutboxItem[] =>
      contents.items.filter(
        (item) => item.owner === owner && item.state !== 'kept',
      ),
    /** What the user gave up in the last 30 days, the latest first. */
    kept: (owner: string): readonly OutboxItem[] =>
      contents.items
        .filter(
          (item) =>
            item.owner === owner && item.state === 'kept' && isStillKept(item),
        )
        .sort((one, other) => (other.keptAt ?? 0) - (one.keptAt ?? 0)),
    get: (id: string) => contents.items.find((item) => item.id === id),
    ownSave: (noteId: string) => contents.saves[noteId],

    /**
     * One entry per note: a later edit replaces the text and keeps the revision it began from. But
     * only if it was made on top of that text. Another window may have been open on the note for
     * longer than that, and then both texts are kept for the user to decide.
     */
    putNote({
      from,
      ...edit
    }: {
      owner: string;
      threadId: string;
      noteId: string;
      baseRevision: number;
      text: string;
      /** This text and earlier ones that the page may have sent before the connection failed. */
      attempted: readonly string[];
      /** Hash of the text that the edit began with, if the page says so. */
      from?: string;
    }): Promise<void> {
      const id = `note:${edit.owner}:${edit.noteId}`;
      const knows = (textHash: string) =>
        from === undefined ||
        from === textHash ||
        edit.attempted.includes(textHash);
      return commit((draft) => {
        const existing = draft.items.find((item) => item.id === id);
        const other =
          existing?.kind === 'note' && !knows(hash(existing.text))
            ? existing
            : undefined;
        // Typing went on in the window whose text has been put beside the other one.
        const beside = draft.items.find(
          (item): item is NoteEdit =>
            item.kind === 'note' &&
            item.state === 'conflict' &&
            item.owner === edit.owner &&
            item.noteId === edit.noteId &&
            item.otherWindow === true &&
            from !== undefined &&
            knows(hash(item.text)),
        );
        const same = beside ?? (other ? undefined : existing);
        if (same?.kind === 'note') {
          same.text = edit.text;
          same.queuedAt = now();
          addAttempts(same, edit.attempted);
          return;
        }
        const item: NoteEdit = {
          ...edit,
          attempted: [...edit.attempted],
          kind: 'note',
          id,
          queuedAt: now(),
          state: 'waiting',
        };
        if (other) {
          item.id = `${id}:${randomUUID()}`;
          item.state = 'conflict';
          item.reason = CHANGED_IN_OTHER_WINDOW;
          item.otherText = other.text;
          item.otherWindow = true;
          item.isOtherFromHere = true;
          item.setAsideAt = now();
        }
        const last = draft.saves[edit.noteId];
        // That save came from another window, and is no reason to replace what it saved.
        if (last?.hash !== undefined && !knows(last.hash)) item.retried = true;
        draft.items.push(item);
      });
    },

    /** The same key twice is the same capture. */
    putCapture({
      id,
      owner,
      mode,
      body,
      spaceId,
      alreadyTried,
    }: Pick<Capture, 'id' | 'owner' | 'mode' | 'body' | 'spaceId'> & {
      /** The page has sent it once without an answer, so it may have been saved. */
      alreadyTried?: boolean;
    }): Promise<void> {
      return commit((draft) => {
        if (draft.items.some((item) => item.id === id)) return;
        draft.items.push({
          id,
          owner,
          mode,
          body,
          spaceId,
          uncertainSince: alreadyTried ? now() : undefined,
          kind: 'capture',
          queuedAt: now(),
          state: 'waiting',
        });
      });
    },

    update<T extends OutboxItem>(
      id: string,
      change: (item: T) => void,
    ): Promise<void> {
      return commit((draft) => {
        const item = draft.items.find((candidate) => candidate.id === id);
        if (item) change(item as T);
      });
    },

    /** Only for what is saved somewhere else. A text the user decided against goes to giveUp(). */
    remove(id: string): Promise<void> {
      return commit((draft) => {
        draft.items = draft.items.filter((item) => item.id !== id);
      });
    },

    /**
     * The user has decided. In one write, so that there is no moment without either the question or
     * the text. It gets an id of its own: a new edit or the same capture must not run into it.
     */
    giveUp(id: string, gaveUp: GivenUp = 'mine'): Promise<void> {
      return commit((draft) => {
        const item = draft.items.find((candidate) => candidate.id === id);
        if (!item) return;
        item.id = `kept:${randomUUID()}`;
        item.state = 'kept';
        item.keptAt = now();
        if (item.kind === 'note') item.gaveUp = gaveUp;
      });
    },

    /**
     * The user has decided about the two texts in `seen`, and the note says `inNote` now. In one
     * write, so that there is no moment without either the question or the text that was given up.
     * If more has been written meanwhile, that is a question of its own: resolves to false.
     */
    async settle(
      seen: NoteEdit,
      inNote: string,
      gaveUp?: GivenUp,
    ): Promise<boolean> {
      let isSettled = false;
      await commit((draft) => {
        const item = draft.items.find((candidate) => candidate.id === seen.id);
        isSettled = item?.kind === 'note' && item.text === seen.text;
        if (isSettled) {
          draft.items = draft.items.filter((candidate) => candidate !== item);
        } else if (item?.kind === 'note') {
          item.otherText = inNote;
        }
        if (gaveUp === undefined) return;
        draft.items.push({
          ...structuredClone(seen),
          id: `kept:${randomUUID()}`,
          state: 'kept',
          keptAt: now(),
          gaveUp,
        });
      });
      return isSettled;
    },

    /** Everything that waits is due now, and its failures are forgotten. */
    makeDue(owner: string): Promise<void> {
      return commit((draft) => {
        for (const item of draft.items) {
          if (item.owner !== owner || item.state !== 'waiting') continue;
          item.notBefore = undefined;
          item.attempts = undefined;
        }
      });
    },

    /**
     * Holds an item back for the user to decide. A note edit also gets an id of its own, so a new
     * edit of the same note cannot replace the text that is waiting for a decision. Only when
     * someone types on in the same open editor does the longer text take the place of the shorter.
     */
    setAside(
      id: string,
      state: 'conflict' | 'refused',
      reason: string,
      otherText?: string,
      title?: string,
      isOtherFromHere?: boolean,
    ): Promise<void> {
      return commit((draft) => {
        const item = draft.items.find((candidate) => candidate.id === id);
        if (!item) return;
        item.state = state;
        item.reason = reason;
        item.setAsideAt = now();
        if (item.kind !== 'note') return;
        item.id = `${item.id}:${item.queuedAt}`;
        item.otherText = otherText;
        item.title = title ?? item.title;
        item.isOtherFromHere = isOtherFromHere;
        if (state !== 'conflict') return;
        draft.items = draft.items.filter(
          (other) =>
            other === item ||
            other.kind !== 'note' ||
            other.state !== 'conflict' ||
            other.owner !== item.owner ||
            other.noteId !== item.noteId ||
            other.baseRevision !== item.baseRevision ||
            !item.attempted.includes(hash(other.text)),
        );
      });
    },

    /**
     * The server has `sentText` as `revision`. An edit made while it was on its way stays, now
     * based on that revision.
     */
    noteSaved(id: string, sentText: string, revision: number): Promise<void> {
      return commit((draft) => {
        const item = draft.items.find((candidate) => candidate.id === id);
        if (item?.kind !== 'note') return;
        draft.saves[item.noteId] = {
          revision,
          at: now(),
          hash: hash(sentText),
        };
        if (item.text === sentText) {
          draft.items = draft.items.filter((candidate) => candidate !== item);
        } else {
          item.baseRevision = revision;
          item.attempted = [];
        }
      });
    },
  };
}

export type Outbox = ReturnType<typeof createOutbox>;
