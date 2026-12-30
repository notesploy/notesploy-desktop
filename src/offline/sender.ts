import { SITE_ROOT_MESSAGE } from '../capture-input';
import {
  addAttempts,
  type Capture,
  type NoteEdit,
  type Outbox,
  type OutboxItem,
} from './outbox';
import { NOTE_LIMIT } from './responder';

// Sends what is in the outbox. Two rules decide everything here: a note is only replaced when
// nobody else has changed it since, and a capture is only taken off the list with proof that it
// was saved.

export interface ApiRequest {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  /** The cookies the account was checked with, so an account switch cannot redirect a save. */
  cookies: string;
  body?: unknown;
  idempotencyKey?: string;
}

export interface ApiAnswer {
  status: number;
  /** The parsed body, or undefined when it was not JSON. */
  data: unknown;
  retryAfterMs?: number;
}

export interface SenderDeps {
  outbox: Outbox;
  /** Rejects when Notesploy cannot be reached. */
  request(request: ApiRequest): Promise<ApiAnswer>;
  /** The server has this text now. Called before the edit leaves the outbox. */
  noteSaved(
    threadId: string,
    noteId: string,
    saved: { text: string; revision: number },
  ): Promise<void>;
  /** The server has this capture now. Called before it leaves the outbox. */
  captureSaved?(id: string, threadId: string): void;
  /** The title of a note from the copy, for when the server no longer has it. */
  titleOf?(threadId: string): Promise<string | undefined>;
  /** Whether this app itself has saved that text last, from any of its windows. */
  isFromHere?(noteId: string, textHash: string): boolean;
  hash(text: string): string;
  now(): number;
}

/** Whose changes, and the cookies they were checked with. */
export interface SenderAccount {
  owner: string;
  cookies: string;
}

/** What became of a decision between two versions. Only 'done' takes the question away. */
export type Decision =
  | 'done'
  /** The other version is a new one, which the user has to see first. */
  | 'changed'
  /** The note no longer exists. The item is 'refused' now and has both texts. */
  | 'gone'
  | 'unreachable'
  /** The server does not take this text. */
  | 'refused'
  /** Both versions do not fit into one note. */
  | 'too-long'
  /** Nobody is signed in, or somebody else. */
  | 'sign-in'
  /** A fault of the server or of the disk. The same decision may well work soon. */
  | 'later';

/** Why a pass ended with something still waiting. */
export type Stopped =
  | { why: 'offline' }
  | { why: 'sign-in' }
  | { why: 'later'; afterMs: number };

export const NOTE_CHANGED = 'This note was also changed somewhere else.';
export const NOTE_GONE = 'This note no longer exists in your Library.';
export const CHECK_LIBRARY =
  'It may already be saved. Check your Library before you send it again.';
export const OUT_OF_NOTES = 'You have used all your notes for this month.';
export const NOT_ACCEPTED = 'Notesploy could not save this.';

const DAY_MS = 24 * 60 * 60_000;
// The API forgets an idempotency key after a day. One minute less, to be sure.
const KEY_LIFETIME_MS = DAY_MS - 60_000;
const DEFAULT_PAUSE_MS = 60_000;
const LONGEST_PAUSE_MS = 60 * 60_000;
const FAULTS_ALLOWED = 8;
// The text itself is the reason, so the same one is never accepted.
const TEXT_REFUSED = [400, 413, 422];

class Unreachable extends Error {}

function errorCode(data: unknown): string | undefined {
  const code = (data as { error?: { code?: unknown } } | undefined)?.error
    ?.code;
  return typeof code === 'string' ? code : undefined;
}

/** The note as the server has it, null when it is gone, undefined when the answer is unreadable. */
function findNote(
  { status, data }: ApiAnswer,
  noteId: string,
): { text: string; revision: number } | null | undefined {
  if (status === 404) return null;
  const notes = (data as { notes?: unknown } | undefined)?.notes;
  if (status !== 200 || !Array.isArray(notes)) return undefined;
  const note = notes.find((candidate) => candidate?.id === noteId);
  if (note === undefined) return null;
  return typeof note.text === 'string' && Number.isInteger(note.revision)
    ? (note as { text: string; revision: number })
    : undefined;
}

const titleIn = ({ data }: ApiAnswer): string | undefined => {
  const title = (data as { title?: unknown } | undefined)?.title;
  return typeof title === 'string' && title.trim() !== '' ? title : undefined;
};

/**
 * Two versions in one note, the other one first. The empty lines matter: the text is Markdown, and
 * without them the divider would make a heading of the line above it.
 */
export function bothVersions(other: string, mine: string): string {
  const [first, second] = [
    other.trimEnd(),
    mine.replace(/^(?:[^\S\n]*\n)+/, ''),
  ];
  if (first === '' || second.trim() === '') return first || second;
  return `${first}\n\n---\n\n${second}`;
}

/** Whether an answer concerns everything that is waiting, not only the item it was about. */
function endOfPass(answer: ApiAnswer): Stopped | undefined {
  const code = errorCode(answer.data);
  if (answer.status === 401 || code === 'MFA_REQUIRED') {
    return { why: 'sign-in' };
  }
  if (answer.status === 429 || code === 'FORBIDDEN_ORIGIN') {
    const afterMs = Math.max(answer.retryAfterMs ?? 0, DEFAULT_PAUSE_MS);
    return { why: 'later', afterMs };
  }
  return undefined;
}

/** What an answer without a usable note means for the decision. */
function troubleIn(answer: ApiAnswer): Decision {
  return endOfPass(answer)?.why === 'sign-in' ? 'sign-in' : 'later';
}

export function createSender({
  outbox,
  request,
  noteSaved,
  captureSaved,
  titleOf,
  isFromHere,
  hash,
  now,
}: SenderDeps) {
  // When the server asks to slow down, nothing of that kind is sent before this time.
  const pausedUntil = { note: 0, capture: 0 };
  const dueAt = (item: OutboxItem) =>
    Math.max(item.notBefore ?? 0, pausedUntil[item.kind]);

  const ask = (details: ApiRequest): Promise<ApiAnswer> =>
    request(details).catch(() => {
      throw new Unreachable();
    });

  /** The user is asked about this item. For a note, they have to know which one it is. */
  async function refuse(id: string, reason: string): Promise<void> {
    const item = outbox.get(id);
    const title =
      item?.kind === 'note'
        ? await titleOf?.(item.threadId).catch(() => undefined)
        : undefined;
    await outbox.setAside(id, 'refused', reason, undefined, title);
  }

  /** The item waits, longer each time, and does not hold up the others. */
  async function postpone(id: string, answer?: ApiAnswer): Promise<void> {
    const attempts = outbox.get(id)?.attempts ?? 0;
    if (attempts + 1 >= FAULTS_ALLOWED) {
      await refuse(id, NOT_ACCEPTED);
      return;
    }
    const pause = Math.min(DEFAULT_PAUSE_MS * 2 ** attempts, LONGEST_PAUSE_MS);
    await outbox.update(id, (draft) => {
      draft.attempts = attempts + 1;
      draft.notBefore = now() + Math.max(answer?.retryAfterMs ?? 0, pause);
    });
  }

  const readNote = (item: NoteEdit, cookies: string) =>
    ask({
      method: 'GET',
      path: `/api/threads/${item.threadId}/reader`,
      cookies,
    });

  const saveNote = (
    item: NoteEdit,
    revision: number,
    cookies: string,
    text = item.text,
  ) =>
    ask({
      method: 'PATCH',
      path: `/api/threads/${item.threadId}/notes/${item.noteId}`,
      cookies,
      body: { expectedRevision: revision, text },
    });

  async function isSaved(item: NoteEdit, revision: number): Promise<void> {
    const { threadId, noteId, text } = item;
    await noteSaved(threadId, noteId, { text, revision }).catch(() => {});
    await outbox.noteSaved(item.id, text, revision);
  }

  /** Reads the note first, so the server's version is never replaced unseen. */
  async function sendNote(
    { id }: NoteEdit,
    cookies: string,
  ): Promise<Stopped | undefined> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const item = outbox.get(id);
      if (item?.kind !== 'note' || item.state !== 'waiting') return undefined;
      const current = await readNote(item, cookies);
      const note = findNote(current, item.noteId);
      if (note === null) {
        await refuse(id, NOTE_GONE);
        return undefined;
      }
      if (note === undefined) {
        const stopped = endOfPass(current);
        if (!stopped) await postpone(id, current);
        return stopped;
      }
      if (note.text === item.text) {
        await isSaved(item, note.revision);
        return undefined;
      }
      const unchangedByOthers =
        note.revision === item.baseRevision ||
        // Not for an old edit that is sent once more: our own last save may well be newer.
        (!item.retried &&
          note.revision === outbox.ownSave(item.noteId)?.revision) ||
        item.attempted.includes(hash(note.text));
      if (!unchangedByOthers) {
        const title = titleIn(current);
        await outbox.setAside(
          id,
          'conflict',
          NOTE_CHANGED,
          note.text,
          title,
          isFromHere?.(item.noteId, hash(note.text)),
        );
        return undefined;
      }

      await outbox.update<NoteEdit>(id, (draft) => {
        // From here on the server has either the version just read or this text.
        draft.baseRevision = note.revision;
        addAttempts(draft, [hash(item.text)]);
      });
      const saved = await saveNote(item, note.revision, cookies);
      const revision = (saved.data as { revision?: unknown } | undefined)
        ?.revision;
      if (saved.status === 200 && typeof revision === 'number') {
        await isSaved(item, revision);
        return undefined;
      }
      // Changed between the two requests: read it again.
      if (saved.status === 409) continue;
      if (TEXT_REFUSED.includes(saved.status)) {
        await refuse(id, NOT_ACCEPTED);
        return undefined;
      }
      if (saved.status === 404) {
        await refuse(id, NOTE_GONE);
        return undefined;
      }
      const stopped = endOfPass(saved);
      if (!stopped) await postpone(id, saved);
      return stopped;
    }
    await postpone(id);
    return undefined;
  }

  /**
   * After a day the server no longer knows the key, so the same request would save a second time.
   * Resolves to 'send', to 'done' when there is nothing to do now, or to the end of the pass.
   */
  async function beforeCapture(
    item: Capture,
    cookies: string,
  ): Promise<'send' | 'done' | Stopped> {
    if (
      item.uncertainSince === undefined ||
      now() - item.uncertainSince < KEY_LIFETIME_MS ||
      // Saving the same bookmark again returns the one that exists.
      item.mode === 'bookmark'
    ) {
      return 'send';
    }
    if (item.body.kind === 'highlight' || !item.body.sourceUrl) {
      await outbox.setAside(item.id, 'refused', CHECK_LIBRARY);
      return 'done';
    }
    const answer = await ask({
      method: 'GET',
      path: `/api/threads/lookup?${new URLSearchParams({ url: item.body.sourceUrl })}`,
      cookies,
    });
    const thread =
      answer.status === 200
        ? (answer.data as { thread?: { savedAt?: string } | null } | undefined)
            ?.thread
        : undefined;
    if (thread === null) return 'send';
    const savedAt = Date.parse(String(thread?.savedAt));
    if (Number.isNaN(savedAt)) {
      const stopped = endOfPass(answer);
      if (!stopped) await postpone(item.id, answer);
      return stopped ?? 'done';
    }
    if (savedAt >= item.uncertainSince - 60_000) {
      await outbox.remove(item.id);
      return 'done';
    }
    // The two times come from different clocks, so a save shortly before may well be this one.
    if (savedAt >= item.uncertainSince - DAY_MS) {
      await outbox.setAside(item.id, 'refused', CHECK_LIBRARY);
      return 'done';
    }
    return 'send';
  }

  async function sendCapture(
    item: Capture,
    cookies: string,
  ): Promise<Stopped | undefined> {
    const next = await beforeCapture(item, cookies);
    if (next !== 'send') return next === 'done' ? undefined : next;
    // Written before the request: if the app stops now, the result is unknown.
    await outbox.update<Capture>(item.id, (draft) => {
      draft.uncertainSince ??= now();
    });
    const answer = await ask({
      method: 'POST',
      path:
        item.mode === 'bookmark' ? '/api/threads/bookmarks' : '/api/threads',
      cookies,
      body: item.body,
      idempotencyKey: item.id,
    });
    const code = errorCode(answer.data);
    const threadId = (answer.data as { threadId?: unknown } | undefined)
      ?.threadId;
    if (
      (answer.status === 201 || answer.status === 202) &&
      typeof threadId === 'string'
    ) {
      captureSaved?.(item.id, threadId);
      await outbox.remove(item.id);
      if (item.spaceId) {
        // The note is saved either way. Its Space can be set by hand if this fails.
        await ask({
          method: 'POST',
          path: `/api/spaces/${item.spaceId}/memberships`,
          cookies,
          body: { operation: 'add', threadIds: [threadId] },
        }).catch(() => {});
      }
      return undefined;
    }
    // It arrived earlier and the user has deleted it since.
    if (code === 'CAPTURE_DELETED') {
      await outbox.remove(item.id);
      return undefined;
    }
    // The key has been used, so something was saved with it.
    if (code === 'IDEMPOTENCY_CONFLICT') {
      await outbox.setAside(item.id, 'refused', CHECK_LIBRARY);
      return undefined;
    }
    if ([401, 403, 429].includes(answer.status)) {
      // Checked before anything is saved, so this attempt did not make the result uncertain.
      await outbox.update<Capture>(item.id, (draft) => {
        draft.uncertainSince = item.uncertainSince;
      });
    }
    if (code === 'USAGE_LIMIT_EXCEEDED') {
      await outbox.setAside(item.id, 'refused', OUT_OF_NOTES);
      return undefined;
    }
    const stopped = endOfPass(answer);
    if (stopped) return stopped;
    if (answer.status < 400 || answer.status === 403 || answer.status >= 500) {
      await postpone(item.id, answer);
      return undefined;
    }
    const reason =
      code === 'INVALID_SOURCE_URL' ? SITE_ROOT_MESSAGE : NOT_ACCEPTED;
    await outbox.setAside(item.id, 'refused', reason);
    return undefined;
  }

  /** Sends everything that may be sent now. Resolves to why something is still waiting, if so. */
  async function send(
    owner: string,
    cookies: string,
    kind?: OutboxItem['kind'],
  ): Promise<Stopped | undefined> {
    const waiting = () =>
      outbox
        .items(owner)
        .filter(
          (item) =>
            item.state === 'waiting' &&
            (kind === undefined || item.kind === kind),
        );
    const due = waiting().filter((item) => dueAt(item) <= now());
    // Edits first: they are quick, and a page may be waiting for them.
    const ordered = [
      ...due.filter((item) => item.kind === 'note'),
      ...due.filter((item) => item.kind === 'capture'),
    ];
    try {
      for (const item of ordered) {
        const stopped =
          item.kind === 'note'
            ? await sendNote(item, cookies)
            : await sendCapture(item, cookies);
        if (stopped?.why === 'later') {
          pausedUntil[item.kind] = now() + stopped.afterMs;
        }
        if (stopped) return stopped;
      }
    } catch (error) {
      if (error instanceof Unreachable) return { why: 'offline' };
      // The outbox could not be written, for example because the disk is full.
      return { why: 'later', afterMs: DEFAULT_PAUSE_MS };
    }
    const later = waiting()
      .map(dueAt)
      .filter((at) => at > now());
    return later.length > 0
      ? { why: 'later', afterMs: Math.max(Math.min(...later) - now(), 1_000) }
      : undefined;
  }

  /**
   * The other version may be from another window of this app and still wait here itself. The server
   * has to get it first. Its old text would look like a third version, and a newer one.
   */
  async function sendOtherWindow(
    id: string,
    owner: string,
    cookies: string,
  ): Promise<Decision | undefined> {
    const item = outbox.get(id);
    if (item?.kind !== 'note' || !item.otherWindow || item.owner !== owner) {
      return undefined;
    }
    const other = outbox
      .items(owner)
      .find(
        (one): one is NoteEdit =>
          one.kind === 'note' &&
          one.state === 'waiting' &&
          one.noteId === item.noteId,
      );
    if (!other) return undefined;
    const stopped = await sendNote(other, cookies);
    if (stopped?.why === 'sign-in') return 'sign-in';
    return outbox.get(other.id)?.state === 'waiting' ? 'later' : undefined;
  }

  /**
   * Carries out what the user decided about the two versions they were shown. Until the server has
   * the chosen one, both texts stay where they are, on disk. Then the question and the version that
   * was given up change places in one write (see outbox.settle). Whatever stops this in between,
   * the user is asked again and nothing is missing.
   */
  async function decide(
    id: string,
    { owner, cookies }: SenderAccount,
    choice: 'mine' | 'other' | 'both',
  ): Promise<Decision> {
    const stopped = await sendOtherWindow(id, owner, cookies);
    if (stopped) return stopped;
    for (let attempt = 0; attempt < 3; attempt++) {
      const item = outbox.get(id);
      // Longer text from the same editor has taken its place.
      if (item?.kind !== 'note' || item.state !== 'conflict') return 'changed';
      // Someone else would be told that the note does not exist.
      if (item.owner !== owner) return 'sign-in';
      const { text: mine, otherText: other } = item;
      const wanted =
        choice === 'mine'
          ? mine
          : choice === 'other'
            ? other
            : bothVersions(other ?? '', mine);
      if (choice === 'both' && (wanted?.length ?? 0) > NOTE_LIMIT) {
        return 'too-long';
      }

      const current = await readNote(item, cookies);
      const note = findNote(current, item.noteId);
      if (note === null) {
        const title = await titleOf?.(item.threadId).catch(() => undefined);
        await outbox.update<NoteEdit>(id, (draft) => {
          draft.state = 'refused';
          draft.reason = NOTE_GONE;
          draft.title ??= title;
        });
        return 'gone';
      }
      if (note === undefined) return troubleIn(current);

      const isOwn =
        note.text === mine || item.attempted.includes(hash(note.text));
      let revision: number | undefined;
      let inNote = note.text;
      if (note.text === wanted) {
        revision = note.revision;
      } else if (note.text !== other && !isOwn) {
        // A version nobody here has seen. It is what the user wants if they want the other one.
        if (choice !== 'other') {
          await outbox.update<NoteEdit>(id, (draft) => {
            draft.otherText = note.text;
            draft.isOtherFromHere = isFromHere?.(item.noteId, hash(note.text));
          });
          return 'changed';
        }
      } else if (wanted !== undefined) {
        if (choice === 'both') {
          // Should the answer be lost, this text on the server is not somebody else's.
          await outbox.update<NoteEdit>(id, (draft) =>
            addAttempts(draft, [hash(wanted)]),
          );
        }
        const saved = await saveNote(item, note.revision, cookies, wanted);
        const answer = saved.data as { revision?: unknown } | undefined;
        if (TEXT_REFUSED.includes(saved.status)) return 'refused';
        // Changed or deleted between the two requests: read it again.
        if (saved.status === 409 || saved.status === 404) continue;
        if (saved.status !== 200 || typeof answer?.revision !== 'number') {
          return troubleIn(saved);
        }
        revision = answer.revision;
        inNote = wanted;
      }

      if (revision !== undefined && wanted !== undefined) {
        // The copy must not go on showing the version they gave up.
        await noteSaved(item.threadId, item.noteId, {
          text: wanted,
          revision,
        }).catch(() => {});
      }
      const gaveUp = { mine: 'other', other: 'mine', both: undefined } as const;
      const isSettled = await outbox.settle(item, inNote, gaveUp[choice]);
      return isSettled ? 'done' : 'changed';
    }
    return 'later';
  }

  const decided = (
    id: string,
    account: SenderAccount,
    choice: 'mine' | 'other' | 'both',
  ): Promise<Decision> =>
    decide(id, account, choice).catch((error) =>
      error instanceof Unreachable ? 'unreachable' : 'later',
    );

  return {
    send,

    /** When the next item is due, if everything that waits has been put off. */
    nextTry(owner: string): number | undefined {
      const times = outbox
        .items(owner)
        .filter((item) => item.state === 'waiting')
        .map(dueAt);
      const next = Math.min(...times);
      return times.length > 0 && next > now() ? next : undefined;
    },

    /** The user does not want to wait. */
    async makeDue(owner: string): Promise<void> {
      pausedUntil.note = 0;
      pausedUntil.capture = 0;
      await outbox.makeDue(owner);
    },

    /**
     * The user chose their own version of a note over the one they were shown. When the server has
     * yet another one by now, that one is kept for them to look at.
     */
    sendAnyway: (id: string, account: SenderAccount) =>
      decided(id, account, 'mine'),

    /**
     * The user chose the other version. It is normally what the server has. Should our own text
     * have replaced it meanwhile, it is put back first.
     */
    keepOther: (id: string, account: SenderAccount) =>
      decided(id, account, 'other'),

    /** Both texts go into the note, one below the other. */
    keepBoth: (id: string, account: SenderAccount) =>
      decided(id, account, 'both'),
  };
}

export type Sender = ReturnType<typeof createSender>;
