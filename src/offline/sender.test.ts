import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SITE_ROOT_MESSAGE } from '../capture-input';
import { NOTE_ROUTE, noteKey } from './copy-keys';
import { createLocalCopy } from './local-copy';
import {
  createOutbox,
  type Capture,
  type NoteEdit,
  type Outbox,
} from './outbox';
import {
  createResponder,
  createThreadLookup,
  TRIED_HEADER,
  type ResponderMode,
} from './responder';
import { encodeRouteData } from './router-data';
import { openSealedFolder, type SealedFolder } from './sealed-folder';
import {
  bothVersions,
  CHECK_LIBRARY,
  createSender,
  NOTE_CHANGED,
  NOTE_GONE,
  NOT_ACCEPTED,
  OUT_OF_NOTES,
  type ApiAnswer,
  type ApiRequest,
  type Sender,
  type SenderDeps,
} from './sender';
import { createSync } from './sync';

const ORIGIN = 'https://app.notesploy.com';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ANNA = 'anna';
const BEN = 'ben';
const cookiesOf = (owner: string) => `theme=dark; session=${owner}`;
const account = (owner: string) => ({ owner, cookies: cookiesOf(owner) });

const THREAD = '11111111-1111-4111-8111-111111111111';
const THREAD_2 = '11111111-1111-4111-8111-222222222222';
const THREAD_BEN = '11111111-1111-4111-8111-333333333333';
const NOTE = 'aaaaaaaa-1111-4111-8111-111111111111';
const NOTE_2 = 'aaaaaaaa-1111-4111-8111-222222222222';
const NOTE_BEN = 'aaaaaaaa-1111-4111-8111-333333333333';
const LINK = 'https://example.com/article';
const TEXT = 'A passage that is long enough to be kept.';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');

let time = 0;
const now = () => time;

interface Version {
  revision: number;
  text: string;
  by: 'here' | 'elsewhere';
}

interface Saved {
  owner: string;
  mode: Capture['mode'];
  body: Record<string, string>;
  threadId: string;
  savedAt: number;
}

const accepted = (status: number, data: unknown): ApiAnswer => ({
  status,
  data,
});

const refused = (
  status: number,
  code: string,
  retryAfterMs?: number,
): ApiAnswer => ({
  status,
  data: { error: { code, message: code, retryable: status >= 500 } },
  retryAfterMs,
});

/**
 * Notesploy's API as the sender uses it. Notes have revisions. Captures have keys that are known
 * for 24 hours, and a known key is answered before any limit is looked at.
 */
class FakeServer {
  readonly notes = new Map<
    string,
    { owner: string; threadId: string; versions: Version[] }
  >();
  saved: Saved[] = [];
  readonly inSpaces: [spaceId: string, threadId: string][] = [];
  /** How many new captures are turned away because too many run at once. */
  busy = 0;
  notesLeft = Infinity;
  private readonly keys = new Map<
    string,
    { input: string; saved: Saved; at: number }
  >();

  constructor(private readonly clock: () => number = now) {
    this.addNote(ANNA, THREAD, NOTE, 'start');
    this.addNote(ANNA, THREAD_2, NOTE_2, 'start 2');
    this.addNote(BEN, THREAD_BEN, NOTE_BEN, 'start of Ben');
  }

  addNote(owner: string, threadId: string, noteId: string, text: string) {
    const versions: Version[] = [{ revision: 5, text, by: 'here' }];
    this.notes.set(noteId, { owner, threadId, versions });
  }

  versions(noteId = NOTE): Version[] {
    return this.notes.get(noteId)?.versions ?? [];
  }

  history(noteId = NOTE): string[] {
    return this.versions(noteId).map(({ text }) => text);
  }

  latest(noteId = NOTE): Version {
    const latest = this.versions(noteId).at(-1);
    if (!latest) throw new Error('No such note.');
    return latest;
  }

  write(noteId: string, text: string, by: Version['by']): Version {
    const version = { revision: this.latest(noteId).revision + 1, text, by };
    this.versions(noteId).push(version);
    return version;
  }

  /** The user's phone saves the note. */
  editElsewhere(text: string, noteId = NOTE): void {
    this.write(noteId, text, 'elsewhere');
  }

  handle(request: ApiRequest): ApiAnswer {
    const owner = /session=(\w+)$/.exec(request.cookies)?.[1];
    if (owner !== ANNA && owner !== BEN) return refused(401, 'UNAUTHORIZED');
    const url = new URL(request.path, ORIGIN);
    const body = request.body as Record<string, string>;
    if (request.method === 'POST') {
      const space = /^\/api\/spaces\/([^/]+)\/memberships$/.exec(url.pathname);
      if (space) {
        const { threadIds } = request.body as { threadIds: string[] };
        for (const id of threadIds) this.inSpaces.push([space[1], id]);
        return accepted(204, undefined);
      }
      const mode = url.pathname.endsWith('/bookmarks') ? 'bookmark' : 'note';
      return this.capture(owner, mode, body, request.idempotencyKey ?? '');
    }
    if (url.pathname === '/api/threads/lookup') {
      const link = url.searchParams.get('url');
      const found = this.saved.findLast(
        (item) => item.owner === owner && item.body.sourceUrl === link,
      );
      return accepted(200, {
        thread: found
          ? {
              id: found.threadId,
              savedAt: new Date(found.savedAt).toISOString(),
              bookmark: found.mode === 'bookmark',
            }
          : null,
      });
    }
    const [, , , threadId, , noteId] = url.pathname.split('/');
    const inThread = [...this.notes].filter(
      ([, note]) => note.threadId === threadId && note.owner === owner,
    );
    if (inThread.length === 0) return refused(404, 'NOT_FOUND');
    if (request.method === 'GET') {
      const notes = inThread.map(([id]) => {
        const { text, revision } = this.latest(id);
        return { id, position: 0, text, revision };
      });
      return accepted(200, { id: threadId, title: 'Tea', notes });
    }
    const note = inThread.find(([id]) => id === noteId);
    if (!note) return refused(404, 'NOT_FOUND');
    const { expectedRevision, text } = request.body as {
      expectedRevision: number;
      text: string;
    };
    if (text.length > 50_000) return refused(400, 'INVALID_REQUEST');
    if (this.latest(noteId).revision !== expectedRevision) {
      return refused(409, 'EDIT_CONFLICT');
    }
    const { revision } = this.write(noteId, text, 'here');
    return accepted(200, { id: noteId, position: 0, text, revision });
  }

  capture(
    owner: string,
    mode: Capture['mode'],
    body: Record<string, string>,
    key: string,
  ): ApiAnswer {
    const keyName = `${owner} ${mode} ${key}`;
    const input = JSON.stringify(Object.entries(body).sort());
    const receipt = ({ threadId }: Saved) =>
      mode === 'bookmark'
        ? accepted(201, { threadId })
        : accepted(202, { threadId, runId: 'run', status: 'queued' });

    const known = this.keys.get(keyName);
    if (known && this.clock() - known.at < DAY) {
      if (known.input !== input) return refused(409, 'IDEMPOTENCY_CONFLICT');
      if (!this.saved.includes(known.saved)) {
        return refused(409, 'CAPTURE_DELETED');
      }
      return receipt(known.saved);
    }
    let saved = this.saved.find(
      (item) =>
        mode === 'bookmark' &&
        item.mode === mode &&
        item.owner === owner &&
        item.body.sourceUrl === body.sourceUrl,
    );
    if (mode === 'note') {
      if (this.busy > 0) {
        this.busy--;
        return refused(429, 'CONCURRENT_LIMIT_EXCEEDED', MINUTE);
      }
      if (this.notesLeft <= 0) {
        return refused(429, 'USAGE_LIMIT_EXCEEDED', 20 * DAY);
      }
      this.notesLeft--;
    }
    if (!saved) {
      const threadId = `thread-${this.saved.length + 1}`;
      saved = { owner, mode, body, threadId, savedAt: this.clock() };
      this.saved.push(saved);
    }
    this.keys.set(keyName, { input, saved, at: this.clock() });
    return receipt(saved);
  }

  /** How often this link or text is in the Library. */
  count(content: string): number {
    return this.saved.filter(
      ({ body }) => (body.pastedText ?? body.sourceUrl) === content,
    ).length;
  }
}

type Act = (deliver: () => ApiAnswer) => ApiAnswer | Promise<ApiAnswer>;

interface Rule {
  on(request: ApiRequest): boolean;
  act: Act;
  times: number;
}

const isRead = ({ path: to }: ApiRequest) => to.endsWith('/reader');
const isSave = ({ method }: ApiRequest) => method === 'PATCH';
const isCapture = ({ path: to }: ApiRequest) =>
  /^\/api\/threads(\/bookmarks)?$/.test(to);
const isLookup = ({ path: to }: ApiRequest) => to.includes('/lookup?');

const cannotReach: Act = () => {
  throw new TypeError('Failed to fetch');
};
/** The server did it, but nobody here heard about it. */
const answerLost: Act = (deliver) => {
  deliver();
  throw new TypeError('Failed to fetch');
};
const answers =
  (status: number, code = 'SERVER_FAULT', retryAfterMs?: number): Act =>
  () =>
    refused(status, code, retryAfterMs);

/** One installation of the app: the outbox, the sender, and the network and disk under them. */
class Desk {
  readonly sent: ApiRequest[] = [];
  outbox!: Outbox;
  sender!: Sender;
  /** Set while a page is open: puts a sent text into the copy, as the app does. */
  noteSaved: SenderDeps['noteSaved'] = async () => {};
  /** Texts that this app has saved from one of its windows. */
  readonly fromHere: string[] = [];
  /** What the server has saved, with whether it was still in the outbox by then. */
  readonly captured: [id: string, threadId: string, isListed: boolean][] = [];
  diskFull = false;
  /** The app is killed at this step. A step is a request or a write, before or after it is done. */
  stopAt = Infinity;
  private steps = 0;
  private rules: Rule[] = [];

  private constructor(
    readonly server: FakeServer,
    private readonly folder: SealedFolder,
  ) {}

  static async start(server: FakeServer, folder?: SealedFolder) {
    const desk = new Desk(server, folder ?? memoryFolder());
    await desk.restart();
    return desk;
  }

  /** Forgets everything that is only in memory and reads the outbox from its folder. */
  async restart(): Promise<void> {
    this.steps = 0;
    this.stopAt = Infinity;
    this.outbox = createOutbox({
      openFolder: async () => ({
        ...this.folder,
        write: async (...args) => {
          this.step();
          if (this.diskFull) throw new Error('ENOSPC');
          await this.folder.write(...args);
          this.step();
        },
      }),
      hash,
      now,
      onChange: () => {},
    });
    await this.outbox.open();
    this.sender = createSender({
      outbox: this.outbox,
      request: (details) => this.request(details),
      noteSaved: (...saved) => this.noteSaved(...saved),
      captureSaved: (id, threadId) =>
        this.captured.push([id, threadId, this.outbox.get(id) !== undefined]),
      titleOf: async () => 'Tea in the copy',
      isFromHere: (_noteId, textHash) =>
        this.fromHere.some((text) => hash(text) === textHash),
      hash,
      now,
    });
  }

  wasStopped = () => this.steps > this.stopAt;

  private step(): void {
    if (this.steps++ >= this.stopAt) throw new Error('The app was stopped.');
  }

  private async request(details: ApiRequest): Promise<ApiAnswer> {
    this.step();
    this.sent.push(structuredClone(details));
    const rule = this.rules.find(({ on, times }) => times > 0 && on(details));
    const deliver = () => this.server.handle(structuredClone(details));
    if (rule) rule.times--;
    const answer = await (rule ? rule.act(deliver) : deliver());
    this.step();
    return answer;
  }

  /** What happens to the next request (or requests) of this kind. */
  when(on: Rule['on'], act: Act, times = 1): void {
    this.rules.push({ on, act, times });
  }

  clearWeather(): void {
    this.rules = [];
    this.diskFull = false;
    this.server.busy = 0;
  }

  type(text: string, revision = 5, noteId = NOTE): Promise<void> {
    const note = this.server.notes.get(noteId);
    if (!note) throw new Error('No such note.');
    time += 1_000;
    return this.outbox.putNote({
      owner: note.owner,
      threadId: note.threadId,
      noteId,
      baseRevision: revision,
      text,
      attempted: [hash(text)],
    });
  }

  keep(
    id: string,
    capture: Partial<Pick<Capture, 'mode' | 'body' | 'owner' | 'spaceId'>> = {},
  ): Promise<void> {
    time += 1_000;
    return this.outbox.putCapture({
      id,
      owner: ANNA,
      mode: 'note',
      body: { sourceUrl: LINK },
      ...capture,
    });
  }

  send = (owner = ANNA) => this.sender.send(owner, cookiesOf(owner));

  /** Sends as the app does, again and again with pauses, until nothing is waiting. */
  async settle(rounds = 30): Promise<void> {
    for (let round = 0; round < rounds; round++) {
      await this.send(ANNA);
      await this.send(BEN);
      if (this.waiting(ANNA).length + this.waiting(BEN).length === 0) return;
      time += 61 * MINUTE;
    }
  }

  waiting = (owner = ANNA) =>
    this.outbox.items(owner).filter(({ state }) => state === 'waiting');

  /** What is set aside for the user, in short. */
  aside = (owner = ANNA) =>
    this.outbox
      .items(owner)
      .filter(({ state }) => state !== 'waiting')
      .map((item) => [
        item.kind === 'note'
          ? item.text
          : (item.body.pastedText ?? item.body.sourceUrl),
        item.reason,
      ]);

  conflicts = (owner = ANNA) =>
    (this.outbox.items(owner) as NoteEdit[])
      .filter(({ state }) => state === 'conflict')
      .map(({ text, otherText }) => ({ mine: text, theirs: otherText }));

  /** What the user decided against. */
  keptTexts = (owner = ANNA) =>
    (this.outbox.kept(owner) as NoteEdit[]).map(({ gaveUp, ...item }) =>
      gaveUp === 'other' ? item.otherText : item.text,
    );
}

function memoryFolder(): SealedFolder {
  const files = new Map<string, Buffer>();
  return {
    read: async (name) => files.get(name) ?? null,
    write: async (name, data) => void files.set(name, Buffer.from(data)),
    remove: async (name) => void files.delete(name),
    names: async () => [...files.keys()],
    destroy: async () => files.clear(),
  };
}

function decode(flat: unknown[], index: number): unknown {
  const value = flat[index];
  if (Array.isArray(value)) return value.map((item) => decode(flat, item));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      flat[Number(key.slice(1))],
      decode(flat, item),
    ]),
  );
}

/** The note page as the responder answers it, on top of a desk's outbox. */
async function openPage(desk: Desk) {
  const copy = createLocalCopy({
    origin: ORIGIN,
    openFolder: async () => memoryFolder(),
    deleteFolder: async () => {},
  });
  await copy.setOwner({
    id: ANNA,
    cookieHash: 'hash',
    sessionExpiresAt: time + 7 * DAY,
    confirmedAt: time,
  });
  const serverPage = () => {
    const { text, revision } = desk.server.latest(NOTE);
    return encodeRouteData(NOTE_ROUTE, {
      notes: [{ id: NOTE, text, revision }],
    });
  };
  const page = {
    mode: 'offline' as ResponderMode,
    /** What the app does after a save and on every sync, when the network lets it. */
    updateCopy: () =>
      copy.write(noteKey(THREAD), {
        type: 'text/x-script',
        body: Buffer.from(serverPage()),
      }),
    /** Loads the note, as after a reload or a refresh of the page's data. */
    async load(): Promise<{ text: string; revision: number }> {
      const response = await respond(
        new Request(`${ORIGIN}/library/t/${THREAD}.data`),
      );
      const data = decode(JSON.parse(await response.text()), 0) as Record<
        string,
        { data: { notes: { text: string; revision: number }[] } }
      >;
      return data[NOTE_ROUTE].data.notes[0];
    },
    async post(
      target: string,
      fields: Record<string, string>,
      headers: Record<string, string> = {},
    ): Promise<number> {
      time += 1_000;
      const response = await respond(
        new Request(`${ORIGIN}${target}.data`, {
          method: 'POST',
          headers,
          body: new URLSearchParams(fields),
        }),
      );
      return response.status;
    },
    save: (text: string, expectedRevision: number) =>
      page.post(`/library/t/${THREAD}`, {
        intent: 'note',
        noteId: NOTE,
        expectedRevision: String(expectedRevision),
        text,
      }),
  };
  const respond = createResponder({
    appOrigin: ORIGIN,
    copy,
    outbox: desk.outbox,
    mode: () => page.mode,
    reader: () => ANNA,
    author: () => ANNA,
    network: async () => new Response(serverPage()),
    mayStillBeOnline: () => false,
    unreachable: async () => {},
    openAfterLibrary: () => {},
    libraryServed: () => {},
    isAppPage: () => true,
    signOut: async () => {},
    noteKept: () => {},
    refused: () => {},
    threadOf: createThreadLookup({
      copy,
      outbox: desk.outbox,
      reader: () => ANNA,
    }),
    hash,
  });
  const sync = createSync({
    copy,
    hash,
    now,
    download: () => Promise.reject(new Error('Not used here.')),
  });
  desk.noteSaved = sync.noteSaved;
  await page.updateCopy();
  return page;
}

let server: FakeServer;
let desk: Desk;

beforeEach(async () => {
  time = Date.UTC(2026, 0, 10, 9);
  server = new FakeServer();
  desk = await Desk.start(server);
});

describe('note edits', () => {
  it('sends edit after edit from a page that still knows the old revision', async () => {
    for (const text of ['a', 'a b', 'a b c']) {
      await desk.type(text, 5);
      expect(await desk.send()).toBeUndefined();
    }
    expect(server.history()).toEqual(['start', 'a', 'a b', 'a b c']);
    expect(desk.outbox.items(ANNA)).toEqual([]);
  });

  it('knows its own save again after a lost answer, more typing and a restart', async () => {
    await desk.type('a');
    desk.when(isSave, answerLost);
    expect(await desk.send()).toEqual({ why: 'offline' });
    await desk.type('a b');
    await desk.restart();
    desk.when(isSave, answerLost);
    expect(await desk.send()).toEqual({ why: 'offline' });
    await desk.type('a b c');
    await desk.restart();

    expect(await desk.send()).toBeUndefined();
    expect(server.history()).toEqual(['start', 'a', 'a b', 'a b c']);
    expect(desk.outbox.items(ANNA)).toEqual([]);
  });

  it('knows a save the page made itself before the connection dropped', async () => {
    // The page's own request arrived, its answer did not, and the page asked again here.
    server.write(NOTE, 'a', 'here');
    await desk.type('a');
    await desk.type('a b');
    await desk.send();
    expect(server.history()).toEqual(['start', 'a', 'a b']);
    expect(desk.conflicts()).toEqual([]);
  });

  it('remembers whose save it saw when its own next one does not get through', async () => {
    server.write(NOTE, 'a', 'here');
    await desk.type('a');
    await desk.type('a b');
    desk.when(isSave, cannotReach);
    await desk.send();
    await desk.restart();
    await desk.send();
    expect(server.history()).toEqual(['start', 'a', 'a b']);
    expect(desk.conflicts()).toEqual([]);
  });

  it.each([
    ['the note was being read', isRead],
    ['the edit was on its way', isSave],
  ])('keeps what was typed while %s', async (_when, on) => {
    await desk.type('a');
    desk.when(on, async (deliver) => {
      const answer = deliver();
      await desk.type('a b');
      return answer;
    });
    await desk.send();
    await desk.settle();
    expect(server.latest().text).toBe('a b');
    expect(desk.aside()).toEqual([]);
  });

  it('never replaces a version from another device, and keeps both texts', async () => {
    await desk.type('mine');
    server.editElsewhere('theirs');
    await desk.send();
    await desk.settle();
    expect(server.history()).toEqual(['start', 'theirs']);
    expect(desk.conflicts()).toEqual([{ mine: 'mine', theirs: 'theirs' }]);
    expect(desk.aside()).toEqual([['mine', NOTE_CHANGED]]);
  });

  it('notices a change from another device between reading and saving', async () => {
    await desk.type('mine');
    desk.when(isSave, (deliver) => {
      server.editElsewhere('theirs');
      return deliver();
    });
    await desk.send();
    expect(server.history()).toEqual(['start', 'theirs']);
    expect(desk.conflicts()).toEqual([{ mine: 'mine', theirs: 'theirs' }]);
  });

  it('does not take a change made on top of its lost save for its own', async () => {
    await desk.type('mine');
    desk.when(isSave, answerLost);
    await desk.send();
    server.editElsewhere('mine and theirs');
    await desk.type('mine and more');
    await desk.settle();
    expect(server.latest().text).toBe('mine and theirs');
    expect(desk.conflicts()).toEqual([
      { mine: 'mine and more', theirs: 'mine and theirs' },
    ]);
  });

  it('asks nothing when the other device wrote the same', async () => {
    await desk.type('same');
    server.editElsewhere('same');
    expect(await desk.send()).toBeUndefined();
    expect(server.history()).toEqual(['start', 'same']);
    expect(desk.outbox.items(ANNA)).toEqual([]);
  });

  it('keeps every text when typing goes on after a conflict', async () => {
    server.editElsewhere('theirs');
    for (const text of ['mine', 'mine 2', 'mine 3']) {
      await desk.type(text, 5);
      await desk.send();
    }
    expect(server.latest().text).toBe('theirs');
    expect(desk.conflicts().map(({ mine }) => mine)).toEqual([
      'mine',
      'mine 2',
      'mine 3',
    ]);
  });

  it('keeps the text of a note that was deleted, and sends the others', async () => {
    await desk.type('mine');
    await desk.type('other', 5, NOTE_2);
    server.notes.delete(NOTE);
    expect(await desk.send()).toBeUndefined();
    expect(desk.aside()).toEqual([['mine', NOTE_GONE]]);
    expect(server.latest(NOTE_2).text).toBe('other');
  });

  it('keeps a text the server does not accept, and sends the others', async () => {
    const long = 'x'.repeat(50_001);
    await desk.type(long);
    await desk.type('other', 5, NOTE_2);
    expect(await desk.send()).toBeUndefined();
    expect(desk.aside()).toEqual([[long, NOT_ACCEPTED]]);
    expect(server.latest(NOTE_2).text).toBe('other');
  });

  it('waits as long as the server asks, but at least a minute', async () => {
    await desk.type('a');
    desk.when(isRead, answers(503, 'API_UNAVAILABLE', 5 * MINUTE));
    expect(await desk.send()).toEqual({ why: 'later', afterMs: 5 * MINUTE });
    time += 5 * MINUTE;
    desk.when(isSave, answers(500));
    // The second fault in a row, so twice the usual minute.
    expect(await desk.send()).toEqual({ why: 'later', afterMs: 2 * MINUTE });
    time += MINUTE;
    await desk.send();
    expect(server.latest().text).toBe('start');
    time += MINUTE;
    await desk.send();
    expect(server.latest().text).toBe('a');
  });

  it('does not put an old edit over newer text of the user’s own', async () => {
    await desk.type('old');
    desk.when(isRead, answers(500), 8);
    await desk.settle();
    expect(desk.aside()).toEqual([['old', NOT_ACCEPTED]]);
    // The user writes on, and this time it is saved.
    await desk.type('new');
    await desk.settle();
    expect(server.latest().text).toBe('new');

    const old = desk.outbox.items(ANNA)[0].id;
    await desk.outbox.update<NoteEdit>(old, (draft) => {
      Object.assign(draft, { state: 'waiting', retried: true });
      draft.attempts = draft.notBefore = undefined;
    });
    await desk.settle();
    expect(server.latest().text).toBe('new');
    expect(desk.conflicts()).toEqual([{ mine: 'old', theirs: 'new' }]);
  });

  it('gives up for now when a note keeps changing under it', async () => {
    await desk.type('a');
    desk.when(isSave, answers(409, 'EDIT_CONFLICT'), Infinity);
    expect(await desk.send()).toEqual({ why: 'later', afterMs: MINUTE });
    expect(desk.sent.length).toBeLessThan(10);
    expect(desk.waiting()).toHaveLength(1);
  });

  // The page repeats a save after 20 seconds, while its first try may still be on its way.
  it('knows its own earlier save when that one arrives late', async () => {
    await desk.type('a');
    await desk.type('a b');
    desk.when(isSave, (deliver) => {
      server.write(NOTE, 'a', 'here');
      return deliver();
    });
    await desk.settle();
    expect(desk.conflicts()).toEqual([]);
    expect(server.history()).toEqual(['start', 'a', 'a b']);
  });

  it('does not let one note that always fails hold up the others', async () => {
    await desk.type('a');
    await desk.type('other', 5, NOTE_2);
    desk.when(({ path: to }) => to.includes(NOTE), answers(500), Infinity);
    await desk.settle();
    expect(server.latest(NOTE_2).text).toBe('other');
  });

  it('does not call a note gone because an answer was unreadable', async () => {
    await desk.type('a');
    desk.when(isRead, () => ({ status: 200, data: undefined }));
    await desk.send();
    expect(desk.aside()).toEqual([]);
  });

  it('does not replace another version after a refresh of the page', async () => {
    const page = await openPage(desk);
    expect(await page.save('mine', 5)).toBe(200);
    server.editElsewhere('theirs');

    // Back online. The server has a hiccup, so the edit waits while the page reads its data.
    page.mode = 'sending';
    desk.when(isRead, answers(503));
    expect(await desk.send()).toMatchObject({ why: 'later' });
    const shown = await page.load();
    expect(shown.text).toBe('mine');

    expect(await page.save('mine and more', shown.revision)).toBe(200);
    await desk.settle();
    expect(server.latest().text).toBe('theirs');
    expect(desk.conflicts()).toEqual([
      { mine: 'mine and more', theirs: 'theirs' },
    ]);
  });

  it('does not lose a sent edit when the connection drops right after', async () => {
    const page = await openPage(desk);
    expect(await page.save('start, first thought', 5)).toBe(200);
    await desk.type('other', 5, NOTE_2);
    desk.when(({ path: to }) => to.includes(THREAD_2), cannotReach);
    expect(await desk.send()).toEqual({ why: 'offline' });
    expect(server.latest().text).toBe('start, first thought');

    // The pass was cut short, so the copy was not updated. The user reloads and goes on writing.
    const shown = await page.load();
    await page.save(`${shown.text}, second thought`, shown.revision);
    await desk.settle();
    const everything = [
      server.latest().text,
      ...desk.conflicts().flatMap(({ mine, theirs }) => [mine, theirs]),
    ].join('\n');
    expect(everything).toContain('second thought');
    expect(everything).toContain('first thought');
  });
});

/** Anna's note, changed here and on her phone. Resolves to the id of the question. */
async function inConflict(mine = 'mine', theirs = 'theirs'): Promise<string> {
  await desk.type(mine);
  server.editElsewhere(theirs);
  await desk.send();
  return desk.outbox.items(ANNA)[0].id;
}

describe('a conflict', () => {
  it('knows the title of the note and when it was found', async () => {
    const id = await inConflict();
    expect(desk.outbox.get(id)).toMatchObject({
      title: 'Tea',
      setAsideAt: time,
    });
  });

  it('takes the title from the copy when the server has no note any more', async () => {
    await desk.type('mine');
    server.notes.delete(NOTE);
    await desk.send();
    expect(desk.outbox.items(ANNA)).toMatchObject([
      { reason: NOTE_GONE, title: 'Tea in the copy' },
    ]);
  });
});

describe('sendAnyway', () => {
  const sendAnyway = (id: string, owner = ANNA) =>
    desk.sender.sendAnyway(id, account(owner));

  it('replaces the other version when the user picks their own', async () => {
    const id = await inConflict();
    const noteSaved = vi.fn(async () => {});
    desk.noteSaved = noteSaved;
    expect(await sendAnyway(id)).toBe('done');
    // The copy has shown the other version so far.
    const { text, revision } = server.latest();
    expect(noteSaved.mock.calls).toEqual([[THREAD, NOTE, { text, revision }]]);
    expect(server.history()).toEqual(['start', 'theirs', 'mine']);
    expect(desk.outbox.items(ANNA)).toEqual([]);
    expect(desk.keptTexts()).toEqual(['theirs']);
  });

  it.each([
    ['the server cannot be reached', cannotReach, 'unreachable'],
    ['the server has a fault', answers(500), 'later'],
    ['the server does not take the text', answers(422), 'refused'],
    ['the session has ended', answers(401), 'sign-in'],
    ['the answer is lost', answerLost, 'unreachable'],
    ['something in between answers', () => accepted(200, undefined), 'later'],
  ])('keeps the text when %s, and works later', async (_when, act, result) => {
    const id = await inConflict();
    desk.when(isSave, act);
    expect(await sendAnyway(id)).toBe(result);
    await desk.restart();
    expect(desk.conflicts()).toEqual([{ mine: 'mine', theirs: 'theirs' }]);
    expect(await sendAnyway(id)).toBe('done');
    expect(server.latest().text).toBe('mine');
  });

  it('reads the note again when it changes that very moment', async () => {
    const id = await inConflict();
    desk.when(isSave, answers(409, 'EDIT_CONFLICT'));
    expect(await sendAnyway(id)).toBe('done');

    const again = await inConflict('mine 2', 'theirs 2');
    desk.when(isSave, (deliver) => {
      server.editElsewhere('theirs 3');
      return deliver();
    });
    expect(await sendAnyway(again)).toBe('changed');
    expect(desk.conflicts()).toEqual([{ mine: 'mine 2', theirs: 'theirs 3' }]);
  });

  it('does not send the text to someone else who signed in meanwhile', async () => {
    const id = await inConflict();
    expect(await sendAnyway(id, BEN)).toBe('sign-in');
    expect(desk.sent.filter(isSave)).toEqual([]);
    expect(desk.conflicts()).toHaveLength(1);
  });

  it('does not replace a version the user has not been shown', async () => {
    const id = await inConflict();
    server.editElsewhere('theirs, and a lot more since');
    expect(await sendAnyway(id)).toBe('changed');
    expect(server.latest().text).toBe('theirs, and a lot more since');
    expect(desk.conflicts()).toEqual([
      { mine: 'mine', theirs: 'theirs, and a lot more since' },
    ]);
  });

  it('does not ask about the user’s own earlier text on the server', async () => {
    await desk.outbox.putNote({
      owner: ANNA,
      threadId: THREAD,
      noteId: NOTE,
      baseRevision: 5,
      text: 'mine, longer',
      attempted: [hash('mine'), hash('mine, longer')],
    });
    server.editElsewhere('theirs');
    await desk.send();
    server.editElsewhere('mine');
    const [{ id }] = desk.outbox.items(ANNA);
    expect(await sendAnyway(id)).toBe('done');
    expect(server.latest().text).toBe('mine, longer');
    // The other version was on the server for a moment only.
    expect(desk.keptTexts()).toEqual(['theirs']);
  });

  it('says so when longer text has taken the place of the one that was shown', async () => {
    const id = await inConflict();
    time += 1_000;
    await desk.outbox.putNote({
      owner: ANNA,
      threadId: THREAD,
      noteId: NOTE,
      baseRevision: 5,
      text: 'mine, longer',
      attempted: [hash('mine'), hash('mine, longer')],
    });
    await desk.send();
    expect(await sendAnyway(id)).toBe('changed');
    expect(desk.conflicts()).toEqual([
      { mine: 'mine, longer', theirs: 'theirs' },
    ]);
  });
});

describe('keepOther', () => {
  const keepOther = (id: string) => desk.sender.keepOther(id, account(ANNA));

  it('changes nothing when the server has the other version', async () => {
    const id = await inConflict();
    expect(await keepOther(id)).toBe('done');
    expect(server.history()).toEqual(['start', 'theirs']);
    expect(desk.outbox.items(ANNA)).toEqual([]);
    expect(desk.keptTexts()).toEqual(['mine']);
  });

  it('puts it back when our own text has taken its place meanwhile', async () => {
    const id = await inConflict();
    server.editElsewhere('mine');
    const noteSaved = vi.fn(async () => {});
    desk.noteSaved = noteSaved;
    expect(await keepOther(id)).toBe('done');
    const { text, revision } = server.latest();
    expect(text).toBe('theirs');
    expect(noteSaved.mock.calls).toEqual([[THREAD, NOTE, { text, revision }]]);
  });

  it('leaves a newer version of the other device alone', async () => {
    const id = await inConflict();
    server.editElsewhere('theirs, longer');
    expect(await keepOther(id)).toBe('done');
    expect(server.latest().text).toBe('theirs, longer');
  });

  it.each([
    ['the server cannot be reached', cannotReach, 'unreachable'],
    ['the server has a fault', answers(500), 'later'],
  ])('keeps both when %s', async (_when, act, result) => {
    const id = await inConflict();
    desk.when(isRead, act);
    expect(await keepOther(id)).toBe(result);
    expect(desk.conflicts()).toEqual([{ mine: 'mine', theirs: 'theirs' }]);
  });
});

describe('keepBoth', () => {
  const keepBoth = (id: string) => desk.sender.keepBoth(id, account(ANNA));
  const BOTH = 'theirs\n\n---\n\nmine';

  it('puts one below the other into the same note', async () => {
    const id = await inConflict();
    expect(await keepBoth(id)).toBe('done');
    expect(server.history()).toEqual(['start', 'theirs', BOTH]);
    expect(desk.outbox.items(ANNA)).toEqual([]);
    // Nothing was given up.
    expect(desk.keptTexts()).toEqual([]);
  });

  it('knows its own text again when the answer was lost', async () => {
    const id = await inConflict();
    desk.when(isSave, answerLost);
    expect(await keepBoth(id)).toBe('unreachable');
    await desk.restart();
    expect(desk.conflicts()).toEqual([{ mine: 'mine', theirs: 'theirs' }]);
    expect(await keepBoth(id)).toBe('done');
    expect(server.history()).toEqual(['start', 'theirs', BOTH]);
  });

  it.each([
    ['their own version', 'sendAnyway', 'mine'],
    ['the other version', 'keepOther', 'theirs'],
  ] as const)(
    'leaves nothing of it when the user then decides for %s',
    async (_name, choice, text) => {
      const id = await inConflict();
      desk.when(isSave, answerLost);
      await keepBoth(id);
      expect(await desk.sender[choice](id, account(ANNA))).toBe('done');
      expect(server.latest().text).toBe(text);
    },
  );

  it('does not add to a version the user has not been shown', async () => {
    const id = await inConflict();
    server.editElsewhere('theirs, longer');
    expect(await keepBoth(id)).toBe('changed');
    expect(server.latest().text).toBe('theirs, longer');
    expect(await keepBoth(id)).toBe('done');
    expect(server.latest().text).toBe('theirs, longer\n\n---\n\nmine');
  });

  it('refuses what does not fit into a note, and asks nobody about it', async () => {
    const id = await inConflict('m'.repeat(30_000), 't'.repeat(30_000));
    const requests = desk.sent.length;
    expect(await keepBoth(id)).toBe('too-long');
    expect(desk.sent).toHaveLength(requests);
    expect(desk.conflicts()).toHaveLength(1);
  });

  it('makes no heading of the last line, and no divider for an empty version', () => {
    expect(bothVersions('Tea\n\n', '\n  \n  - milk\n')).toBe(
      'Tea\n\n---\n\n  - milk\n',
    );
    expect(bothVersions('', 'mine')).toBe('mine');
    expect(bothVersions('theirs', ' \n')).toBe('theirs');
  });
});

describe('a version from another window that still waits itself', () => {
  /** Two windows have changed the same text, and nothing has been sent yet. */
  async function twoWindows(): Promise<string> {
    await desk.type('window 1');
    await desk.outbox.putNote({
      owner: ANNA,
      threadId: THREAD,
      noteId: NOTE,
      baseRevision: 5,
      text: 'window 2',
      attempted: [hash('window 2')],
      from: hash('start'),
    });
    expect(desk.conflicts()).toEqual([
      { mine: 'window 2', theirs: 'window 1' },
    ]);
    const item = desk.outbox
      .items(ANNA)
      .find(({ state }) => state === 'conflict');
    return item?.id ?? '';
  }

  it('is sent first, so that nobody is asked about their old text', async () => {
    const id = await twoWindows();
    desk.when(isSave, answers(503));
    const decide = () => desk.sender.sendAnyway(id, account(ANNA));
    expect(await decide()).toBe('later');
    expect(desk.conflicts()).toEqual([
      { mine: 'window 2', theirs: 'window 1' },
    ]);
    expect(await decide()).toBe('done');
    expect(server.history()).toEqual(['start', 'window 1', 'window 2']);
    expect(desk.keptTexts()).toEqual(['window 1']);
    expect(desk.outbox.items(ANNA)).toEqual([]);
  });

  it('is the one that stays when the user wants that', async () => {
    const id = await twoWindows();
    expect(await desk.sender.keepOther(id, account(ANNA))).toBe('done');
    expect(server.latest().text).toBe('window 1');
    expect(desk.keptTexts()).toEqual(['window 2']);
  });

  it('says so when it cannot be sent at all', async () => {
    const id = await twoWindows();
    desk.when(isSave, cannotReach);
    expect(await desk.sender.keepBoth(id, account(ANNA))).toBe('unreachable');
    expect(desk.conflicts()).toHaveLength(1);
    expect(desk.waiting()).toHaveLength(1);
  });
});

describe('where the other version comes from', () => {
  const isFromHere = () =>
    (desk.outbox.items(ANNA)[0] as NoteEdit).isOtherFromHere === true;

  it('is this app when one of its windows has saved it', async () => {
    desk.fromHere.push('saved here');
    server.editElsewhere('saved here');
    await desk.type('mine');
    await desk.send();
    expect(desk.conflicts()).toEqual([{ mine: 'mine', theirs: 'saved here' }]);
    expect(isFromHere()).toBe(true);
    // A newer version from the phone takes its place.
    server.editElsewhere('phone');
    const [{ id }] = desk.outbox.items(ANNA);
    expect(await desk.sender.sendAnyway(id, account(ANNA))).toBe('changed');
    expect(isFromHere()).toBe(false);
  });

  it('is another device otherwise', async () => {
    server.editElsewhere('phone');
    await desk.type('mine');
    await desk.send();
    expect(isFromHere()).toBe(false);
  });
});

describe('any decision', () => {
  const choices = ['sendAnyway', 'keepOther', 'keepBoth'] as const;

  it.each(choices)(
    '%s does not settle text that is written at that moment',
    async (choice) => {
      const id = await inConflict();
      server.editElsewhere(choice === 'keepOther' ? 'mine' : 'theirs');
      desk.when(isSave, async (deliver) => {
        await desk.outbox.update<NoteEdit>(id, (item) => {
          item.text = 'mine, longer';
        });
        return deliver();
      });
      expect(await desk.sender[choice](id, account(ANNA))).toBe('changed');
      const { text } = server.latest();
      expect(desk.conflicts()).toEqual([
        { mine: 'mine, longer', theirs: text },
      ]);
      const everywhere = [text, ...desk.keptTexts()].join('|');
      expect(everywhere).toContain('mine');
      expect(everywhere).toContain('theirs');
    },
  );

  it.each(choices)(
    '%s keeps both texts when the note is gone',
    async (choice) => {
      const id = await inConflict();
      server.notes.delete(NOTE);
      expect(await desk.sender[choice](id, account(ANNA))).toBe('gone');
      await desk.restart();
      expect(desk.outbox.get(id)).toMatchObject({
        state: 'refused',
        reason: NOTE_GONE,
        text: 'mine',
        otherText: 'theirs',
      });
    },
  );

  it.each(choices)(
    '%s loses neither text wherever the app is killed',
    async (choice) => {
      let stops = 0;
      for (const serverHas of ['theirs', 'mine']) {
        for (let stopAt = 0; ; stopAt++) {
          server = new FakeServer();
          desk = await Desk.start(server);
          const id = await inConflict();
          if (serverHas === 'mine') server.editElsewhere('mine');
          await desk.restart();
          desk.stopAt = stopAt;
          await desk.sender[choice](id, account(ANNA));
          const stopped = desk.wasStopped();

          await desk.restart();
          const where = `${serverHas}, stopped at ${stopAt}`;
          const asked = desk
            .conflicts()
            .flatMap(({ mine, theirs }) => [mine, theirs]);
          const everywhere = [
            server.latest().text,
            ...desk.keptTexts(),
            ...asked,
          ].join('|');
          expect(everywhere, where).toContain('mine');
          expect(everywhere, where).toContain('theirs');
          // Asked again, the same answer ends it.
          if (desk.conflicts().length > 0) {
            const again = await desk.sender[choice](id, account(ANNA));
            expect(again, where).toBe('done');
          }
          expect(desk.conflicts(), where).toEqual([]);
          if (!stopped) break;
          stops++;
        }
      }
      // Reads and writes of the server and of the disk.
      expect(stops).toBeGreaterThanOrEqual(8);
    },
  );

  it.each(choices)(
    '%s goes on asking when the disk is full',
    async (choice) => {
      const id = await inConflict();
      desk.diskFull = true;
      expect(await desk.sender[choice](id, account(ANNA))).toBe('later');
      desk.diskFull = false;
      await desk.restart();
      expect(desk.conflicts()).toEqual([{ mine: 'mine', theirs: 'theirs' }]);
    },
  );
});

describe('captures', () => {
  it('saves once when the answer is lost, also across a restart', async () => {
    await desk.keep('key-1');
    desk.when(isCapture, answerLost, 2);
    expect(await desk.send()).toEqual({ why: 'offline' });
    await desk.restart();
    expect(await desk.send()).toEqual({ why: 'offline' });
    await desk.restart();
    time += 23 * HOUR;
    expect(await desk.send()).toBeUndefined();
    expect(server.count(LINK)).toBe(1);
    expect(desk.outbox.items(ANNA)).toEqual([]);
    // The server only knows it again by the same key with the same content.
    const [first, ...rest] = desk.sent.filter(isCapture);
    expect(rest).toEqual([first, first]);
  });

  it('writes down that it is about to send, and does not send if it cannot', async () => {
    await desk.keep('key-1');
    desk.diskFull = true;
    await desk.send();
    // Without the note on disk, a crash now could mean a second copy a day later.
    expect(desk.sent.filter(isCapture)).toEqual([]);
    desk.diskFull = false;
    await desk.send();
    expect(server.count(LINK)).toBe(1);
  });

  it('sends without a question what never left the computer, however late', async () => {
    const body = { kind: 'highlight', pastedText: TEXT };
    await desk.keep('key-1', { body });
    time += 40 * DAY;
    await desk.restart();
    expect(await desk.send()).toBeUndefined();
    expect(server.count(TEXT)).toBe(1);
  });

  describe('after a day, when the server has forgotten the key', () => {
    it.each([
      ['had arrived', answerLost],
      ['had not arrived', cannotReach],
    ])('looks a link up, and has it once if it %s', async (_what, act) => {
      await desk.keep('key-1');
      desk.when(isCapture, act);
      await desk.send();
      time += 24 * HOUR;
      await desk.restart();
      expect(await desk.send()).toBeUndefined();
      expect(server.count(LINK)).toBe(1);
      expect(desk.outbox.items(ANNA)).toEqual([]);
    });

    it('does not mistake an older save of the same link for this one', async () => {
      server.capture(ANNA, 'note', { sourceUrl: LINK }, 'last year');
      time += 300 * DAY;
      await desk.keep('key-1');
      desk.when(isCapture, cannotReach);
      await desk.send();
      time += 2 * DAY;
      await desk.send();
      expect(server.count(LINK)).toBe(2);
    });

    it('still saves once when that late try loses its answer too', async () => {
      await desk.keep('key-1');
      desk.when(isCapture, cannotReach);
      await desk.send();
      time += 2 * DAY;
      desk.when(isCapture, answerLost);
      await desk.send();
      time += 2 * DAY;
      await desk.settle();
      expect(server.count(LINK)).toBe(1);
      expect(desk.outbox.items(ANNA)).toEqual([]);
    });

    it('asks the user about a text, which cannot be looked up', async () => {
      const body = { kind: 'highlight', pastedText: TEXT, sourceUrl: LINK };
      await desk.keep('key-1', { body });
      desk.when(isCapture, answerLost);
      await desk.send();
      time += 24 * HOUR;
      expect(await desk.send()).toBeUndefined();
      expect(server.count(TEXT)).toBe(1);
      expect(desk.aside()).toEqual([[TEXT, CHECK_LIBRARY]]);
    });

    it('simply saves a bookmark again, which changes nothing', async () => {
      await desk.keep('key-1', { mode: 'bookmark' });
      desk.when(isCapture, answerLost);
      await desk.send();
      time += 3 * DAY;
      expect(await desk.send()).toBeUndefined();
      expect(server.count(LINK)).toBe(1);
      expect(desk.outbox.items(ANNA)).toEqual([]);
    });

    it.each([
      ['has a fault', 503, 'later'],
      ['asks to slow down', 429, 'later'],
      ['has ended the session', 401, 'sign-in'],
    ])('is not offline when the lookup %s', async (_what, status, why) => {
      await desk.keep('key-1');
      desk.when(isCapture, cannotReach);
      await desk.send();
      time += 2 * DAY;
      desk.when(isLookup, answers(status, 'FAULT'));
      expect(await desk.send()).toMatchObject({ why });
    });

    it('does not send again on an unreadable lookup', async () => {
      await desk.keep('key-1');
      desk.when(isCapture, answerLost);
      await desk.send();
      time += 2 * DAY;
      desk.when(isLookup, () => ({ status: 200, data: undefined }));
      await desk.send();
      expect(server.count(LINK)).toBe(1);
    });

    it('finds the save although this computer runs five minutes fast', async () => {
      server = new FakeServer(() => time - 5 * MINUTE);
      desk = await Desk.start(server);
      await desk.keep('key-1');
      desk.when(isCapture, answerLost);
      await desk.send();
      time += 2 * DAY;
      await desk.settle();
      expect(server.count(LINK)).toBe(1);
    });

    it('counts the try the page made before the connection dropped', async () => {
      const page = await openPage(desk);
      // The page's request arrives, its answer does not, and the page asks again here.
      server.capture(ANNA, 'note', { sourceUrl: LINK }, 'key-1');
      const fields = {
        intent: 'capture',
        kind: 'link',
        idempotencyKey: 'key-1',
        sourceUrl: LINK,
      };
      await page.post('/library', fields, { [TRIED_HEADER]: '' });
      time += 2 * DAY;
      await desk.settle();
      expect(server.count(LINK)).toBe(1);
    });
  });

  it('is done with a capture that arrived and was deleted since', async () => {
    await desk.keep('key-1');
    desk.when(isCapture, answerLost);
    await desk.send();
    server.saved = [];
    expect(await desk.send()).toBeUndefined();
    expect(server.count(LINK)).toBe(0);
    expect(desk.outbox.items(ANNA)).toEqual([]);
  });

  it.each([
    ['without a receipt', 202, {}],
    ['that is not JSON', 200, undefined],
    ['with an empty body', 204, undefined],
  ])(
    'does not take an answer %s as proof of a save',
    async (_what, status, data) => {
      await desk.keep('key-1');
      desk.when(isCapture, () => ({ status, data }));
      expect(await desk.send()).toMatchObject({ why: 'later' });
      expect(desk.waiting()).toHaveLength(1);
      await desk.settle();
      expect(server.count(LINK)).toBe(1);
    },
  );

  it('works through a long list although only a few may run at once', async () => {
    const links = Array.from({ length: 12 }, (_, n) => `${LINK}/${n}`);
    for (const [n, sourceUrl] of links.entries()) {
      await desk.keep(`key-${n}`, { body: { sourceUrl } });
    }
    for (let round = 0; round < 6; round++) {
      const before = server.saved.length;
      desk.when(
        isCapture,
        (deliver) => {
          const left = 3 - (server.saved.length - before);
          if (left <= 0) server.busy = 1;
          return deliver();
        },
        Infinity,
      );
      await desk.send();
      desk.clearWeather();
      time += MINUTE;
    }
    expect(server.saved.map(({ body }) => body.sourceUrl)).toEqual(links);
    expect(desk.outbox.items(ANNA)).toEqual([]);
  });

  it('holds notes back when the month is used up, but still saves bookmarks', async () => {
    server.notesLeft = 0;
    await desk.keep('key-1');
    await desk.keep('key-2', {
      mode: 'bookmark',
      body: { sourceUrl: `${LINK}/2` },
    });
    expect(await desk.send()).toBeUndefined();
    expect(desk.aside()).toEqual([[LINK, OUT_OF_NOTES]]);
    expect(server.count(`${LINK}/2`)).toBe(1);
  });

  it('says which note a capture has become, before it leaves the list', async () => {
    await desk.keep('key-1');
    await desk.send();
    expect(desk.captured).toEqual([['key-1', expect.any(String), true]]);
  });

  it('says what is wrong with a link that is no page', async () => {
    await desk.keep('key-1');
    desk.when(isCapture, answers(400, 'INVALID_SOURCE_URL'));
    await desk.send();
    expect(desk.aside()).toEqual([[LINK, SITE_ROOT_MESSAGE]]);
  });

  it('lets one capture with server faults wait, longer each time, and sends the rest', async () => {
    await desk.keep('bad');
    await desk.keep('good', { body: { sourceUrl: `${LINK}/2` } });
    desk.when(
      ({ idempotencyKey }) => idempotencyKey === 'bad',
      answers(500),
      3,
    );
    const pauses: number[] = [];
    for (let round = 0; round < 3; round++) {
      const stopped = await desk.send();
      if (stopped?.why !== 'later') throw new Error('It should wait.');
      pauses.push(stopped.afterMs / MINUTE);
      // Not a moment earlier.
      time += stopped.afterMs - 1;
      const requests = desk.sent.length;
      await desk.send();
      expect(desk.sent).toHaveLength(requests);
      time += 1;
    }
    expect(server.count(`${LINK}/2`)).toBe(1);
    expect(pauses).toEqual([1, 2, 4]);
    await desk.send();
    expect(server.count(LINK)).toBe(1);
  });

  it('knows when it tries again, unless something is due now', async () => {
    expect(desk.sender.nextTry(ANNA)).toBeUndefined();
    await desk.keep('bad');
    expect(desk.sender.nextTry(ANNA)).toBeUndefined();
    desk.when(isCapture, answers(500), 2);
    await desk.send();
    expect(desk.sender.nextTry(ANNA)).toBe(time + MINUTE);
    expect(desk.sender.nextTry(BEN)).toBeUndefined();
    await desk.keep('new');
    expect(desk.sender.nextTry(ANNA)).toBeUndefined();
  });

  it('is sent at once when the user does not want to wait', async () => {
    await desk.keep('first');
    desk.when(isCapture, answers(500));
    await desk.send();
    await desk.keep('second', { body: { sourceUrl: `${LINK}/2` } });
    desk.when(isCapture, answers(429, 'RATE_LIMITED', 20 * MINUTE));
    await desk.send();
    expect(desk.sender.nextTry(ANNA)).toBe(time + 20 * MINUTE);
    await desk.sender.makeDue(ANNA);
    await desk.send();
    expect(desk.waiting()).toEqual([]);
    expect(server.saved).toHaveLength(2);
  });

  it('asks the user in the end, and keeps the key in case it had arrived', async () => {
    await desk.keep('key-1');
    desk.when(
      isCapture,
      (deliver) => {
        deliver();
        return refused(500, 'INTERNAL_ERROR');
      },
      Infinity,
    );
    await desk.settle();
    expect(desk.aside()).toEqual([[LINK, NOT_ACCEPTED]]);
    expect(desk.outbox.get('key-1')).toMatchObject({
      uncertainSince: expect.any(Number),
    });
    expect(server.count(LINK)).toBe(1);
  });

  it('adds the note to its Space, and never saves it again for that', async () => {
    await desk.keep('key-1', { spaceId: 'biology' });
    await desk.keep('key-2', {
      spaceId: 'biology',
      body: { sourceUrl: `${LINK}/2` },
    });
    desk.when(({ path: to }) => to.startsWith('/api/spaces/'), cannotReach);
    expect(await desk.send()).toBeUndefined();
    await desk.settle();
    expect(server.saved).toHaveLength(2);
    expect(server.inSpaces).toEqual([['biology', 'thread-2']]);
  });

  it('knows that a capture held back by limits was never saved', async () => {
    const body = { kind: 'highlight', pastedText: TEXT };
    await desk.keep('key-1', { body });
    server.busy = 2;
    await desk.send();
    time += MINUTE;
    await desk.send();
    // The lid is closed for the weekend.
    time += 2 * DAY;
    await desk.send();
    expect(desk.aside()).toEqual([]);
    expect(server.count(TEXT)).toBe(1);
  });

  it('does not give up at the first fault after a wait for limits', async () => {
    await desk.keep('key-1');
    server.busy = 10;
    for (let round = 0; round < 10; round++) {
      await desk.send();
      time += MINUTE;
    }
    desk.when(isCapture, answers(503));
    await desk.send();
    expect(desk.aside()).toEqual([]);
  });

  it('does not let one capture that is always blocked hold up the others', async () => {
    await desk.keep('blocked');
    await desk.keep('fine', { body: { sourceUrl: `${LINK}/2` } });
    desk.when(
      ({ idempotencyKey }) => idempotencyKey === 'blocked',
      () => ({ status: 403, data: undefined }),
      Infinity,
    );
    await desk.settle();
    expect(server.count(`${LINK}/2`)).toBe(1);
  });

  it('repeats the very request the page made', async () => {
    const page = await openPage(desk);
    const pastedText = `${TEXT}\n`;
    server.capture(ANNA, 'note', { sourceUrl: LINK, pastedText }, 'key-1');
    await page.post('/library', {
      intent: 'capture',
      kind: 'link',
      idempotencyKey: 'key-1',
      sourceUrl: LINK,
      pastedText,
    });
    await desk.settle();
    expect(server.saved).toHaveLength(1);
    expect(desk.aside()).toEqual([]);
  });
});

describe('a pass', () => {
  it('sends only what belongs to the account, with the cookies it was checked with', async () => {
    await desk.type('by Anna');
    await desk.type('by Ben', 5, NOTE_BEN);
    await desk.keep('anna-key');
    await desk.keep('ben-key', {
      owner: BEN,
      body: { sourceUrl: `${LINK}/ben` },
    });
    await desk.send(BEN);
    expect(new Set(desk.sent.map(({ cookies }) => cookies))).toEqual(
      new Set([cookiesOf(BEN)]),
    );
    expect(JSON.stringify(desk.sent)).not.toContain('Anna');
    expect(server.latest(NOTE).text).toBe('start');
    expect(server.saved.map(({ owner }) => owner)).toEqual([BEN]);

    // Anna's changes are still there when she signs in again.
    await desk.restart();
    await desk.send(ANNA);
    expect(server.latest(NOTE).text).toBe('by Anna');
    expect(server.saved.map(({ owner, body }) => [owner, body])).toEqual([
      [BEN, { sourceUrl: `${LINK}/ben` }],
      [ANNA, { sourceUrl: LINK }],
    ]);
  });

  it('keeps everything when the session has ended, and goes on after a sign-in', async () => {
    await desk.type('a');
    await desk.keep('key-1');
    expect(await desk.sender.send(ANNA, 'session=ended')).toEqual({
      why: 'sign-in',
    });
    expect(await desk.sender.send(ANNA, 'session=ended', 'capture')).toEqual({
      why: 'sign-in',
    });
    desk.when(isRead, answers(403, 'MFA_REQUIRED'));
    expect(await desk.send()).toEqual({ why: 'sign-in' });
    expect(desk.waiting()).toHaveLength(2);

    expect(await desk.send()).toBeUndefined();
    expect(server.latest().text).toBe('a');
    expect(server.count(LINK)).toBe(1);
  });

  it('sends notes before captures, or only the kind that was asked for', async () => {
    await desk.keep('key-1');
    await desk.type('a');
    await desk.sender.send(ANNA, cookiesOf(ANNA), 'note');
    expect(desk.waiting().map(({ kind }) => kind)).toEqual(['capture']);
    await desk.type('a b');
    await desk.send();
    expect(desk.sent.map(({ method }) => method)).toEqual([
      'GET',
      'PATCH',
      'GET',
      'PATCH',
      'POST',
    ]);
  });

  it('does not blame the network for a full disk', async () => {
    await desk.type('a');
    desk.diskFull = true;
    expect(await desk.send()).not.toEqual({ why: 'offline' });
  });
});

describe('long sequences', () => {
  /** Edits and captures with everything that may go wrong, cut off at one step. */
  async function sequence(on: Desk) {
    let kept = '';
    const type = async (text: string) => {
      await on.type(text);
      kept = text;
    };
    await type('one');
    await on.keep('link');
    await on.keep('text', { body: { kind: 'highlight', pastedText: TEXT } });
    await on.keep('mark', {
      mode: 'bookmark',
      body: { sourceUrl: `${LINK}/mark` },
    });
    on.when(isSave, async (deliver) => {
      const answer = deliver();
      await type('one two');
      return answer;
    });
    on.when(isSave, answerLost);
    on.when(isCapture, answerLost);
    return {
      run: async () => {
        for (let round = 0; round < 5; round++) {
          await on.send();
          time += MINUTE;
        }
      },
      kept: () => kept,
    };
  }

  it('ends well wherever the app is killed', async () => {
    let stops = 0;
    for (let stopAt = 0; ; stopAt++) {
      server = new FakeServer();
      desk = await Desk.start(server);
      const { run, kept } = await sequence(desk);
      // Counting starts after the changes above are safely stored.
      await desk.restart();
      desk.stopAt = stopAt;
      await run();
      const stopped = desk.wasStopped();

      await desk.restart();
      desk.clearWeather();
      await desk.settle();
      expect(desk.outbox.items(ANNA), `stopped at ${stopAt}`).toEqual([]);
      expect(
        [kept(), 'one two'],
        `stopped at ${stopAt}: what was kept must be there`,
      ).toContain(server.latest().text);
      expect(server.saved, `stopped at ${stopAt}`).toHaveLength(3);
      if (!stopped) break;
      stops++;
    }
    // Reads, writes and requests of two edits and three captures.
    expect(stops).toBeGreaterThan(30);
  });

  it('picks up from a real encrypted folder after every single step', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notesploy-sender-'));
    try {
      const folder = await openSealedFolder({
        dir,
        vault: {
          isAvailable: async () => true,
          seal: async (text) => Buffer.from(text),
          open: async (sealed) => ({ text: `${sealed}`, reseal: false }),
        },
        onLockedKey: 'keep',
      });
      if (!folder) throw new Error('The folder did not open.');
      desk = await Desk.start(server, folder);
      await desk.type('mine');
      await desk.keep('key-1');
      await desk.restart();
      desk.when(isSave, answerLost);
      await desk.send();
      await desk.type('mine and more');
      await desk.restart();
      server.editElsewhere('theirs');
      await desk.send(BEN);
      await desk.restart();
      await desk.send(ANNA);
      await desk.restart();
      expect(server.latest().text).toBe('theirs');
      expect(desk.conflicts()).toEqual([
        { mine: 'mine and more', theirs: 'theirs' },
      ]);
      expect(server.count(LINK)).toBe(1);
      const stored = await fs.readFile(path.join(dir, 'items'));
      expect(stored.includes('mine and more')).toBe(false);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  /** The same numbers on every run, so a failure can be repeated by its seed. */
  function randomFrom(seed: number) {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
    };
  }

  // On a busy computer it takes longer than the usual limit.
  it(
    'loses, repeats and overwrites nothing in 150 random weeks',
    { timeout: 60_000 },
    async () => {
      for (let seed = 1; seed <= 150; seed++) {
        time = Date.UTC(2026, 0, 10, 9);
        server = new FakeServer();
        desk = await Desk.start(server);
        const random = randomFrom(seed);
        const chance = (part: number) => random() < part;
        let words = 0;

        // The open page of each note: what it shows, and what it has loaded from the server.
        const pages = [NOTE, NOTE_2, NOTE_BEN].map((noteId) => ({
          noteId,
          owner: noteId === NOTE_BEN ? BEN : ANNA,
          text: server.latest(noteId).text,
          revision: 5,
          seen: new Set([5]),
        }));
        type Page = (typeof pages)[number];
        /** Texts the page was told are kept. Each one contains those before it on the same page. */
        const kept = new Map<Page, string[]>(pages.map((page) => [page, []]));
        const captured = new Map<string, string>();

        const typeOn = async (page: Page) => {
          page.text += ` w${++words}`;
          const { text } = page;
          const stored = await desk.type(text, page.revision, page.noteId).then(
            () => true,
            () => false,
          );
          if (stored) kept.get(page)?.push(text);
        };
        const load = (page: Page) => {
          const waiting = desk
            .waiting(page.owner)
            .find(
              (item) => item.kind === 'note' && item.noteId === page.noteId,
            );
          if (waiting?.kind === 'note') {
            page.text = waiting.text;
            return;
          }
          const { text, revision } = server.latest(page.noteId);
          Object.assign(page, { text, revision });
          page.seen.add(revision);
        };
        const weather: Act = async (deliver) => {
          const roll = random();
          if (roll < 0.08) return answerLost(deliver);
          if (roll < 0.16) return cannotReach(deliver);
          if (roll < 0.22) return refused(503, 'API_UNAVAILABLE');
          if (roll < 0.26) {
            deliver();
            return refused(500, 'INTERNAL_ERROR');
          }
          if (roll < 0.32) server.busy = 1;
          if (roll > 0.94) await typeOn(pages[0]);
          const answer = deliver();
          server.busy = 0;
          if (roll > 0.88 && roll < 0.94) await typeOn(pages[1]);
          return answer;
        };
        const pick = <T>(items: readonly T[]) =>
          items[Math.floor(random() * items.length)];

        desk.when(() => true, weather, Infinity);
        for (let turn = 0; turn < 60; turn++) {
          const roll = random();
          desk.diskFull = chance(0.05);
          if (roll < 0.3) {
            await typeOn(pick(pages));
          } else if (roll < 0.62) {
            await desk.send(pick([ANNA, ANNA, BEN]));
          } else if (roll < 0.7) {
            server.editElsewhere(`phone ${++words}`, pick(pages).noteId);
          } else if (roll < 0.82) {
            const content = `${LINK}/${++words}`;
            const owner = pick([ANNA, BEN]);
            const isText = chance(0.4);
            await desk
              .keep(`key-${words}`, {
                owner,
                mode: !isText && chance(0.3) ? 'bookmark' : 'note',
                body: isText
                  ? { kind: 'highlight', pastedText: content }
                  : { sourceUrl: content },
              })
              .then(() => captured.set(content, owner))
              .catch(() => {});
          } else if (roll < 0.9) {
            time += random() * 30 * HOUR;
          } else if (roll < 0.95) {
            load(pick(pages));
          } else {
            await desk.restart();
            pages.forEach(load);
          }
        }
        desk.clearWeather();
        await desk.settle();

        const where = `seed ${seed}`;
        expect(desk.waiting(ANNA), where).toEqual([]);
        expect(desk.waiting(BEN), where).toEqual([]);
        for (const page of pages) {
          const versions = server.versions(page.noteId);
          const asked = desk.aside(page.owner).map(([content]) => content);
          const everywhere = [...versions.map(({ text }) => text), ...asked];
          for (const text of kept.get(page) ?? []) {
            expect(
              everywhere.some((other) => other?.startsWith(text)),
              `${where}: "${text}" is gone`,
            ).toBe(true);
          }
          versions.forEach((version, index) => {
            const replaced = versions[index - 1];
            if (version.by !== 'here' || replaced?.by !== 'elsewhere') return;
            expect(
              page.seen.has(replaced.revision),
              `${where}: "${replaced.text}" was replaced unseen`,
            ).toBe(true);
          });
        }
        for (const [content, owner] of captured) {
          const isAsked = desk
            .aside(owner)
            .some(([other]) => other === content);
          const count = server.count(content);
          expect(count, `${where}: ${content} twice`).toBeLessThan(2);
          expect(count === 1 || isAsked, `${where}: ${content} is gone`).toBe(
            true,
          );
        }
        for (const { owner, body } of server.saved) {
          const content = body.pastedText ?? body.sourceUrl;
          // One that is missing here was refused by the disk, and must not have been sent.
          expect(captured.get(content), `${where}: ${content}`).toBe(owner);
        }
      }
    },
  );
});
