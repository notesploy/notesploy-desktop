import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createOfflineMode,
  type OfflineMode,
  type OfflineStatus,
  type SessionLike,
} from './offline-mode';
import type { OutboxItem } from './outbox';
import { keepOpenNotes } from './open-notes';
import { FROM_HEADER, KEPT_HEADER, TRIED_HEADER } from './responder';
import { encodeActionData, encodeRouteData } from './router-data';
import type { SealedFolder } from './sealed-folder';
import { OUT_OF_NOTES } from './sender';

const APP = 'https://app.notesploy.com';
const COOKIE = '__Host-notesploy-session';
const THREAD = 'a1b2c3d4-0000-4000-8000-000000000001';
const NOTE = 'a1b2c3d4-0000-4000-8000-000000000011';
const NOTE_DATA = `/library/t/${THREAD}.data?_routes=routes%2Flibrary.thread`;
const READER = `GET /api/threads/${THREAD}/reader`;
const PATCH = `PATCH /api/threads/${THREAD}/notes/${NOTE}`;
const SESSION = 'GET /api/auth/get-session';
const SAVE = 'POST /api/threads';
const LINK = 'https://example.com/tea';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => pass(1);
/** The computer sleeps: the clock goes on, but nothing happens. */
const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** Something that has to wait until the test says so. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

function decode(body: string): any {
  const flat = JSON.parse(body.split('\n')[0]) as unknown[];
  const read = (index: number): unknown => {
    if (index === -5) return null;
    if (index < 0) return undefined;
    const entry = flat[index];
    if (Array.isArray(entry)) return entry.map(read);
    if (typeof entry !== 'object' || entry === null) return entry;
    return Object.fromEntries(
      Object.entries(entry).map(([key, value]) => [
        flat[Number(key.slice(1))],
        read(value as number),
      ]),
    );
  };
  return read(0);
}

const json = (data: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

interface ServerRequest {
  method: string;
  path: string;
  user: string | undefined;
  headers: Headers;
  body: string;
}

/** Notesploy with two accounts and one note, which is Anna's. */
function fakeServer() {
  const server = {
    up: true,
    /** Who each session cookie belongs to. */
    sessions: new Map([
      ['anna-1', 'anna'],
      ['anna-2', 'anna'],
      ['ben-1', 'ben'],
    ]),
    sessionEnds: Date.now() + 7 * DAY,
    note: { text: 'Green tea', revision: 1 },
    /** Every text the note ever had on the server. */
    history: ['Green tea'],
    captures: [] as { user: string; key: string; at: number; body: any }[],
    frame: 'sidebar 1',
    collections: 'Recipes',
    log: [] as string[],
    /** Whether the shell's own marks got out. */
    marksSeen: false,
    /** Called before a request is answered. An answer from here is used instead of the usual one. */
    before: async (_label: string): Promise<Response | void> => {},
    /** Called when the server is done, before the answer arrives. */
    after: async (_label: string): Promise<void> => {},

    change(text: string) {
      server.note = { text, revision: server.note.revision + 1 };
      server.history.push(text);
    },

    async answer(request: ServerRequest): Promise<Response> {
      const label = `${request.method} ${request.path.split('?')[0]}`;
      if (!server.up) throw new TypeError('Failed to fetch');
      server.log.push(`${request.user ?? 'nobody'}: ${label}`);
      server.marksSeen ||= [...request.headers.keys()].some((name) =>
        name.startsWith('x-notesploy-'),
      );
      const special = await server.before(label);
      if (!server.up) throw new TypeError('Failed to fetch');
      const answer = special ?? normal(request);
      if (!special) await server.after(label);
      return answer;
    },
  };

  function saveNote(request: ServerRequest, revision: number, text: string) {
    if (request.user !== 'anna') return 404;
    if (revision !== server.note.revision) return 409;
    server.change(text);
    return 200;
  }

  function saveCapture(user: string, key: string, body: unknown) {
    // The API forgets a key after a day.
    const known = server.captures.findLast(
      (capture) =>
        capture.user === user &&
        capture.key === key &&
        Date.now() - capture.at < DAY,
    );
    if (!known) server.captures.push({ user, key, at: Date.now(), body });
  }

  function normal(request: ServerRequest): Response {
    const { method, user, headers } = request;
    const url = new URL(request.path, APP);
    const { pathname } = url;
    const form = new URLSearchParams(request.body);
    if (method !== 'GET' && headers.get('origin') !== APP) {
      return json({ error: { code: 'FORBIDDEN_ORIGIN' } }, 403);
    }
    if (pathname === '/api/auth/get-session') {
      return json(
        user === undefined
          ? null
          : {
              user: { id: user },
              session: { expiresAt: new Date(server.sessionEnds) },
            },
      );
    }
    if (pathname.startsWith('/assets/')) {
      return new Response('x={"routes":{}}', {
        headers: { 'content-type': 'text/javascript' },
      });
    }
    if (user === undefined) {
      if (pathname.startsWith('/api/')) {
        return json({ error: { code: 'UNAUTHORIZED' } }, 401);
      }
      if (pathname.endsWith('.data')) {
        return new Response('[["SingleFetchRedirect",1],"/login"]', {
          status: 202,
        });
      }
      throw new Error("Attempted to redirect, but redirect policy was 'error'");
    }
    if (pathname === '/library') {
      return new Response(
        `<script src="/assets/manifest-v1.js"></script>Library of ${user}`,
        { headers: { 'content-type': 'text/html' } },
      );
    }
    if (pathname === `/library/t/${THREAD}.data`) {
      if (method === 'POST') {
        const revision = Number(form.get('expectedRevision'));
        const status = saveNote(request, revision, form.get('text') ?? '');
        const { revision: saved } = server.note;
        const data =
          status === 200
            ? { ok: true, note: { id: NOTE, revision: saved } }
            : { error: 'This content changed.', conflict: true };
        return new Response(encodeActionData(data), {
          status,
          headers: { 'x-remix-response': 'yes' },
        });
      }
      if (user !== 'anna') return new Response('', { status: 404 });
      return new Response(
        encodeRouteData('routes/library.thread', {
          thread: {
            id: THREAD,
            title: 'Teas of the world',
            notes: [{ id: NOTE, ...server.note }],
          },
        }),
      );
    }
    if (pathname === '/library.data' && method === 'POST') {
      const { intent: _, idempotencyKey, ...body } = Object.fromEntries(form);
      saveCapture(user, idempotencyKey, body);
      return new Response(encodeActionData({ captured: 'x' }));
    }
    if (pathname === '/api/threads/lookup') {
      const thread = server.captures.findLast(
        ({ body }) => body.sourceUrl === url.searchParams.get('url'),
      );
      return json({
        thread: thread ? { savedAt: new Date(thread.at) } : null,
      });
    }
    if (pathname === '/api/threads' && method === 'POST') {
      saveCapture(
        user,
        headers.get('idempotency-key') ?? '',
        JSON.parse(request.body),
      );
      return json({ threadId: 'x', runId: 'y', status: 'queued' }, 202);
    }
    if (pathname === '/api/threads') {
      const { revision } = server.note;
      const row = {
        id: THREAD,
        revision,
        updatedAt: `${revision}`,
        status: 'ready',
      };
      return json({ items: user === 'anna' ? [row] : [], nextCursor: null });
    }
    if (pathname === '/api/collections') return json({ items: [] });
    if (pathname === '/api/account/preferences') return json({ ok: true });
    if (pathname === `/api/threads/${THREAD}/reader`) {
      return user === 'anna'
        ? json({ notes: [{ id: NOTE, ...server.note }] })
        : json({ error: { code: 'THREAD_NOT_FOUND' } }, 404);
    }
    if (method === 'PATCH') {
      const { expectedRevision, text } = JSON.parse(request.body);
      const status = saveNote(request, expectedRevision, text);
      return json({ id: NOTE, ...server.note }, status);
    }
    if (pathname.endsWith('.data')) {
      const route = url.searchParams.get('_routes') ?? '';
      const data =
        route === 'routes/workspace'
          ? { frame: server.frame }
          : { page: `${pathname} of ${user}`, collections: server.collections };
      return new Response(encodeRouteData(route, data));
    }
    return json({});
  }
  return server;
}

/** A folder on a disk that stays when the app is closed. */
function fakeDisk() {
  const files = new Map<string, Buffer>();
  const disk = {
    files,
    /** Writes wait for this. */
    writing: undefined as Promise<void> | undefined,
    open: async (): Promise<SealedFolder> => {
      let destroyed = false;
      return {
        read: async (name) => files.get(name) ?? null,
        write: async (name, data) => {
          await disk.writing;
          if (destroyed) throw new Error('The folder has been deleted.');
          files.set(name, data);
        },
        remove: async (name) => void files.delete(name),
        names: async () => [...files.keys()],
        destroy: async () => {
          destroyed = true;
          files.clear();
        },
      };
    },
  };
  return disk;
}

type Listener = Parameters<SessionLike['cookies']['on']>[1];

/** The computer: its cookies and its disk outlive the app, and the page asks through `request`. */
function createWorld() {
  const server = fakeServer();
  const copyDisk = fakeDisk();
  const outboxDisk = fakeDisk();
  let cookie: string | undefined = 'anna-1';
  let listeners: Listener[] = [];
  let handler: ((request: Request) => Promise<Response>) | undefined;
  /** How many note edits were waiting whenever the handler was removed. */
  const leftBehind: number[] = [];

  const user = () => cookie && server.sessions.get(cookie);
  const changed = (value: string, cause: string, removed: boolean) => {
    for (const listener of listeners) {
      listener({}, { name: COOKIE, value }, cause, removed);
    }
  };

  /** Everything in the outbox on disk, whoever it belongs to. */
  const stored = (): OutboxItem[] =>
    JSON.parse(outboxDisk.files.get('items')?.toString() ?? '{"items":[]}')
      .items;
  /** What of it has not been sent. */
  const unsent = () => stored().filter(({ state }) => state !== 'kept');

  const world = {
    server,
    copyDisk,
    outboxDisk,
    stored,
    unsent,
    leftBehind,
    isNetworkUp: true,
    isInUse: true,
    /** How often Chromium's own cache was emptied. */
    cacheCleared: 0,
    handled: () => handler !== undefined,
    cookie: () => cookie,

    signIn(value: string) {
      if (cookie !== undefined) changed(cookie, 'overwrite', true);
      cookie = value;
      changed(value, 'inserted', false);
    },
    removeCookie(cause = 'expired-overwrite') {
      const old = cookie;
      cookie = undefined;
      if (old !== undefined) changed(old, cause, true);
    },
    /** What signing out in the page does while Notesploy can be reached. */
    signOut() {
      if (cookie !== undefined) server.sessions.delete(cookie);
      world.removeCookie();
    },

    async launch({ keepCopy = true } = {}) {
      listeners = [];
      handler = undefined;
      const session: SessionLike = {
        async fetch(input, init) {
          // Otherwise the shell would answer its own requests.
          expect(init?.bypassCustomProtocolHandlers).toBe(true);
          const request = input instanceof Request ? input : undefined;
          const url = new URL(request?.url ?? String(input));
          const headers = new Headers(request?.headers ?? init?.headers);
          if (init?.credentials !== 'omit') {
            headers.set('cookie', `${COOKIE}=${cookie}`);
          }
          const sent = headers.get('cookie')?.split('=')[1];
          return server.answer({
            method: request?.method ?? init?.method ?? 'GET',
            path: url.pathname + url.search,
            user: sent && server.sessions.get(sent),
            headers,
            body: request ? await request.text() : String(init?.body ?? ''),
          });
        },
        protocol: {
          handle(_scheme, added) {
            if (handler) throw new Error('Already handled.');
            handler = added;
          },
          unhandle() {
            leftBehind.push(
              unsent().filter(
                (item) =>
                  item.kind === 'note' &&
                  item.state === 'waiting' &&
                  item.owner === user(),
              ).length,
            );
            handler = undefined;
          },
          isProtocolHandled: () => handler !== undefined,
        },
        cookies: {
          get: async () =>
            cookie === undefined ? [] : [{ name: COOKIE, value: cookie }],
          remove: async () => world.removeCookie('explicit'),
          flushStore: async () => {},
          on: (_event, listener) => listeners.push(listener),
        },
        clearCache: async () => void world.cacheCleared++,
      };

      const statuses: OfflineStatus[] = [];
      const onFrameOutdated = vi.fn(async () => true);
      const onRefused = vi.fn();
      const onSignedOut = vi.fn();
      const onSynced = vi.fn();
      const onReachable = vi.fn();
      const onNoteKept = vi.fn();
      const onSignedIn = vi.fn();
      const refreshPages = vi.fn(async (_after?: 'capture') => {
        await app.page.load().catch(() => {});
      });
      const offline = createOfflineMode({
        appOrigin: APP,
        cookieName: COOKIE,
        session,
        requestPage: async (request) => {
          const url = new URL(request.url);
          return server
            .answer({
              method: request.method,
              path: url.pathname + url.search,
              user: user(),
              headers: request.headers,
              body: await request.text(),
            })
            .catch((error: Error) => {
              if (!/redirect/.test(error.message)) throw error;
              return new Response(null, {
                status: 302,
                headers: { location: `${APP}/login` },
              });
            });
        },
        isInUse: () => world.isInUse,
        onRefused,
        openCopyFolder: () => copyDisk.open(),
        deleteCopyFolder: async () => copyDisk.files.clear(),
        openOutboxFolder: () => outboxDisk.open(),
        hash: (text) => `hash of ${text}`,
        isNetworkUp: () => world.isNetworkUp,
        isAppPage: (path) => path.startsWith('/library'),
        refreshPages,
        onReachable,
        onNoteKept,
        onSignedIn,
        onFrameOutdated,
        onStatus: (status) => statuses.push(status),
        onSynced,
        onSignedOut,
        keepCopy,
        log: () => {},
      });

      /** Asks as the page does: on the network, and once more when that fails (page-bridge.ts). */
      async function request(
        path: string,
        fields?: Record<string, string>,
        accept = '*/*',
        marks: Record<string, string> = {},
      ): Promise<Response> {
        const make = (again: boolean) =>
          new Request(APP + path, {
            headers: {
              accept,
              ...(again && { [TRIED_HEADER]: '' }),
              ...marks,
            },
            ...(fields && {
              method: 'POST',
              body: new URLSearchParams(fields),
            }),
          });
        const send = async (again = false) => {
          if (handler) {
            const response = await handler(make(again));
            if (response.type === 'error') {
              throw new TypeError('Failed to fetch');
            }
            return response;
          }
          return server.answer({
            method: fields ? 'POST' : 'GET',
            path,
            user: user(),
            headers: new Headers({ origin: APP }),
            body: new URLSearchParams(fields).toString(),
          });
        };
        try {
          const response = await send();
          if (fields?.intent !== 'note') return response;
          if (response.status === 200 && !response.headers.has(KEPT_HEADER)) {
            await offline.noteSavedByPage(path, fields.noteId, {
              text: fields.text,
              revision: Number(fields.expectedRevision) + 1,
            });
          }
          const isTaken = response.status === 409 && offline.takeRefusedSave();
          return isTaken ? await send(true) : response;
        } catch (error) {
          if (!(await offline.requestFailed(false))) throw error;
          return send(true);
        }
      }

      /** The note, open in a window. Like the web app, it keeps the highest revision it has seen. */
      const openPage = () => {
        const page = {
          text: '',
          revision: 0,
          /** The editor is open: it keeps its own text, whatever is read. */
          isEditing: false,
          /** What page-bridge.ts knows: the data last read, the last save, and all that was sent. */
          read: { text: '', revision: 0 },
          saved: { text: '', revision: 0, over: '' },
          /** The version the editor began with, or the one saved since. */
          shown() {
            const { read, saved } = page;
            const isNewer =
              read.revision > saved.revision ||
              (read.revision === saved.revision && read.text !== saved.over);
            return isNewer ? read : saved;
          },
          sent: [] as { hash: string; revision: number }[],
          sentOn: (revision: number) =>
            page.sent
              .filter((one) => one.revision === revision)
              .map((one) => one.hash),
          /** The page is loaded from the start, and knows nothing of before. */
          reset() {
            page.isEditing = false;
            page.revision = 0;
            page.read = { text: '', revision: 0 };
            page.saved = { text: '', revision: 0, over: '' };
            page.sent.length = 0;
          },
          /** `meanwhile` happens while the data is on its way. */
          async load(meanwhile = () => {}) {
            const response = await request(NOTE_DATA);
            let body = await response.text();
            meanwhile();
            const { text, revision } = page.shown();
            if (page.isEditing && offline.canKeepEdits() && revision > 0) {
              const own = page.sentOn(revision);
              const open = { text, revision, noteId: NOTE, own };
              body = keepOpenNotes(body, [open], (t) => `hash of ${t}`) ?? body;
            }
            const { notes } = decode(body)['routes/library.thread'].data.thread;
            page.read = { text: notes[0].text, revision: notes[0].revision };
            if (!page.isEditing) page.text = notes[0].text;
            page.revision = Math.max(page.revision, notes[0].revision);
          },
          async type(text: string) {
            const base = page.revision;
            const own = `hash of ${text}`;
            page.sent = page.sent.filter((one) => one.hash !== own);
            const earlier = page.sentOn(base).join(',');
            page.sent.push({ hash: own, revision: base });
            const response = await request(
              `/library/t/${THREAD}.data`,
              {
                intent: 'note',
                noteId: NOTE,
                expectedRevision: String(page.revision),
                text,
              },
              '*/*',
              {
                [TRIED_HEADER]: earlier,
                [FROM_HEADER]: `hash of ${page.shown().text}`,
              },
            );
            const { data } = decode(await response.text());
            if (data.ok) {
              page.text = text;
              page.saved = {
                text,
                revision: data.note.revision,
                over: page.read.text,
              };
              page.revision = Math.max(page.revision, data.note.revision);
            }
            return data as { ok?: boolean; error?: string };
          },
        };
        return page;
      };
      const page = openPage();

      const app = {
        offline,
        statuses,
        onFrameOutdated,
        onSynced,
        onSignedOut,
        onSignedIn,
        onReachable,
        onNoteKept,
        onRefused,
        refreshPages,
        request,
        page,
        openPage,
        openLibrary: async () =>
          (await request('/library', undefined, 'text/html')).text(),
        async goOffline() {
          server.up = false;
          offline.connectionLost();
          await settle();
        },
        async goOnline() {
          server.up = true;
          offline.checkConnection();
          await settle();
        },
        captureLink: (isOpen?: () => boolean) =>
          offline.capture({ mode: 'note', body: { sourceUrl: LINK } }, isOpen),
      };
      await offline.open();
      apps.push(app);
      return app;
    },

    /** The app with a complete copy, showing the note. */
    async ready() {
      const app = await world.launch();
      app.offline.openFromCopy();
      app.offline.opened();
      await pass(5 * SECOND);
      expect(app.offline.canShowPages()).toBe(true);
      app.offline.pageOpened(`/library/t/${THREAD}`);
      await app.page.load();
      server.log.length = 0;
      return app;
    },
  };
  return world;
}

type World = ReturnType<typeof createWorld>;
type App = Awaited<ReturnType<World['launch']>>;
let apps: { offline: OfflineMode }[] = [];
let world: World;

/** Holds back the first matching request until the test lets it go. */
function hold(label: string) {
  const { open, opened } = gate();
  const arrived = gate();
  world.server.before = async (current) => {
    if (current !== label) return;
    arrived.open();
    await opened;
  };
  return { release: open, arrived: arrived.opened };
}

/** Answers a request with an error, the given number of times. */
function refuse(label: string, times: number, answer: () => Response) {
  let left = times;
  world.server.before = async (current) => {
    if (current === label && left-- > 0) return answer();
  };
}
const unavailable = () => json({ error: { code: 'API_UNAVAILABLE' } }, 503);

/** Nothing is left: everything was sent and the page talks to Notesploy directly again. */
async function expectAllDone(app: App) {
  // The page may still have a save under way that was made on the old revision.
  await pass(4 * SECOND);
  expect(world.unsent()).toEqual([]);
  expect(world.handled()).toBe(false);
  expect(app.offline.status()).toEqual({
    offline: false,
    waiting: 0,
    attention: 0,
  });
  expect(world.leftBehind.every((count) => count === 0)).toBe(true);
  expect(world.server.marksSeen).toBe(false);
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date'],
    now: new Date('2026-12-01T10:00:00Z'),
  });
  // No spread in the waits between two tries.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  world = createWorld();
});

afterEach(async () => {
  for (const app of apps) await app.offline.close();
  apps = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('opening the app', () => {
  it('has no copy the first time, and makes one', async () => {
    const app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(false);
    expect(world.handled()).toBe(false);
    app.offline.opened();
    await pass(5 * SECOND);
    expect(app.offline.summary()).toMatchObject({ notes: 1, canStore: true });
    expect(world.handled()).toBe(false);
  });

  it('opens from the copy, then reads everything again and steps aside', async () => {
    await (await world.ready()).offline.close();
    world.server.change('Green tea, two sugars');
    const app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(true);
    expect(await app.openLibrary()).toContain('Library of anna');
    await app.page.load();
    expect(app.page.text).toBe('Green tea');
    // Nothing had to be waited for.
    expect(world.server.log).toEqual([]);

    app.offline.opened();
    await settle();
    expect(app.page.text).toBe('Green tea, two sugars');
    await expectAllDone(app);
  });

  it('opens without a network, and joins in when it is back', async () => {
    await (await world.ready()).offline.close();
    world.server.up = false;
    world.isNetworkUp = false;
    const app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(true);
    expect(await app.openLibrary()).toContain('Library of anna');
    await app.page.load();
    app.offline.opened();
    await pass(HOUR);
    expect(app.offline.status().offline).toBe(true);
    expect(world.handled()).toBe(true);

    // Nobody tells the app: it finds out by asking.
    world.server.up = true;
    world.isNetworkUp = true;
    app.refreshPages.mockClear();
    await pass(75 * SECOND);
    expect(app.refreshPages).toHaveBeenCalled();
    expect(app.onReachable).toHaveBeenCalledTimes(1);
    await expectAllDone(app);
  });

  it('opens on a network without internet', async () => {
    await (await world.ready()).offline.close();
    world.server.up = false;
    const app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(true);
    expect(await app.openLibrary()).toContain('Library of anna');
    expect((await app.request('/api/usage')).status).toBe(200);
    expect((await app.request('/api/unknown')).status).toBe(503);
    app.offline.opened();
    await settle();
    expect(app.offline.status().offline).toBe(true);
    await app.page.load();
    expect(app.page.text).toBe('Green tea');
  });

  it('shows the copy to nobody but its owner', async () => {
    await (await world.ready()).offline.close();
    world.signIn('ben-1');
    const app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(false);
    expect(app.offline.canShowPages()).toBe(false);
    app.offline.opened();
    await pass(5 * SECOND);
    expect(app.offline.summary().notes).toBe(0);
    await app.goOffline();
    expect(await app.openLibrary()).toContain('Library of ben');
    await expect(app.page.load()).rejects.toThrow('Failed to fetch');
  });

  it('opens after the session ran out, for a month', async () => {
    await (await world.ready()).offline.close();
    world.server.up = false;
    world.removeCookie('expired');
    // Gone before its time: someone deleted it.
    let app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(false);
    await app.offline.close();

    sleep(8 * DAY);
    app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(true);
    await app.offline.close();

    sleep(23 * DAY);
    app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(false);
  });

  it('says so when the names around the page have changed', async () => {
    await (await world.ready()).offline.close();
    const app = await world.launch();
    app.offline.openFromCopy();
    app.offline.opened();
    await pass(10 * SECOND);
    expect(app.onFrameOutdated).not.toHaveBeenCalled();
    world.server.frame = 'sidebar 2';
    await pass(11 * MINUTE);
    expect(app.onFrameOutdated).toHaveBeenCalledTimes(1);

    // Loading the page once more must not lead to the next reload.
    expect(app.offline.reopenFromCopy()).toBe(true);
    app.offline.opened();
    await pass(HOUR);
    expect(app.onFrameOutdated).toHaveBeenCalledTimes(1);
    await expectAllDone(app);
  });

  it('does not say so when the page has been loaded again meanwhile', async () => {
    await (await world.ready()).offline.close();
    const app = await world.launch();
    app.offline.openFromCopy();
    app.offline.opened();
    await pass(SECOND);
    // As after a new release: the page notices by itself and loads again, now from the network.
    world.server.frame = 'sidebar 2';
    app.offline.opened();
    await pass(HOUR);
    expect(app.onFrameOutdated).not.toHaveBeenCalled();
    await app.offline.close();
  });

  it('reads the data again after a page from the copy, however long it took to load', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    await app.goOnline();
    expect(world.handled()).toBe(true);
    await app.openLibrary();
    // The shell steps aside while the page is still loading.
    await pass(4 * SECOND);
    expect(world.handled()).toBe(false);
    app.refreshPages.mockClear();
    app.offline.opened();
    await pass(SECOND);
    expect(app.refreshPages).toHaveBeenCalledTimes(1);
    await expectAllDone(app);
  });

  it('says so after a start without a network, too', async () => {
    await (await world.ready()).offline.close();
    world.server.up = false;
    world.isNetworkUp = false;
    const app = await world.launch();
    app.offline.openFromCopy();
    await app.openLibrary();
    app.offline.opened();
    world.server.frame = 'sidebar 2';
    world.isNetworkUp = true;
    await app.goOnline();
    await pass(HOUR);
    await app.offline.close();
    expect(app.onFrameOutdated).toHaveBeenCalledTimes(1);
  });

  it('stays offline when a new window opens meanwhile', async () => {
    const app = await world.ready();
    await app.goOffline();
    app.offline.openFromCopy();
    await app.openLibrary();
    app.offline.opened();
    await settle();
    expect(app.offline.status().offline).toBe(true);
  });
});

describe('losing the connection', () => {
  it('keeps edits, shows them again and sends them once', async () => {
    const app = await world.ready();
    await app.goOffline();
    expect(await app.page.type('Oolong')).toMatchObject({ ok: true });
    expect(await app.page.type('Oolong, no sugar')).toMatchObject({ ok: true });
    await app.page.load();
    expect(app.page.text).toBe('Oolong, no sugar');
    expect(app.statuses.at(-1)).toMatchObject({
      offline: true,
      waiting: 1,
      attention: 0,
    });

    await app.goOnline();
    expect(world.server.history).toEqual(['Green tea', 'Oolong, no sugar']);
    expect(app.page).toMatchObject({ text: 'Oolong, no sugar', revision: 2 });
    await expectAllDone(app);

    // The page goes on by itself, on the revision it was given.
    expect(await app.page.type('Rooibos')).toMatchObject({ ok: true });
    expect(world.server.note).toEqual({ text: 'Rooibos', revision: 3 });
  });

  it('catches the save that finds out the connection is gone', async () => {
    const app = await world.ready();
    world.server.up = false;
    expect(await app.page.type('Oolong')).toMatchObject({ ok: true });
    await app.goOnline();
    expect(world.server.note.text).toBe('Oolong');
    await expectAllDone(app);
  });

  it('does not take a save whose answer was lost for a conflict', async () => {
    const app = await world.ready();
    world.server.after = async () => {
      world.server.up = false;
      throw new TypeError('Failed to fetch');
    };
    await app.page.type('Oolong');
    await app.page.type('Oolong, no sugar');
    world.server.after = async () => {};
    await app.goOnline();
    expect(world.server.history).toEqual([
      'Green tea',
      'Oolong',
      'Oolong, no sugar',
    ]);
    await expectAllDone(app);
  });

  it('sends edits after a restart', async () => {
    const first = await world.ready();
    await first.goOffline();
    await first.page.type('Oolong');
    await first.offline.close();
    world.server.up = true;
    const app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(true);
    await app.page.load();
    expect(app.page.text).toBe('Oolong');
    app.offline.opened();
    await settle();
    expect(world.server.note.text).toBe('Oolong');
    await expectAllDone(app);
  });

  it('is not fooled by a sign-in page of the network', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    world.server.before = async () =>
      new Response('<html>Welcome to our Wi-Fi</html>');
    world.server.up = true;
    await pass(HOUR);
    expect(app.offline.status()).toMatchObject({ offline: true, waiting: 1 });
    await app.page.load();
    expect(app.page.text).toBe('Oolong');
    world.server.before = async () => {};
    await pass(75 * SECOND);
    await expectAllDone(app);
  });

  it('refreshes the pages when it is back, even with nothing to send', async () => {
    const app = await world.ready();
    await app.goOffline();
    world.server.change('Edited on the phone');
    await app.goOnline();
    expect(app.page.text).toBe('Edited on the phone');
    await expectAllDone(app);
  });
});

describe('captures', () => {
  it('are saved once, although the first answer is lost', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.captureLink();
    expect(app.offline.status().waiting).toBe(1);
    world.server.after = async (label) => {
      if (label !== SAVE) return;
      world.server.up = false;
      throw new TypeError('Failed to fetch');
    };
    await app.goOnline();
    expect(world.server.captures).toHaveLength(1);
    expect(app.offline.status().waiting).toBe(1);

    world.server.after = async () => {};
    world.server.up = true;
    await pass(5 * MINUTE);
    expect(world.server.captures).toHaveLength(1);
    await expectAllDone(app);
  });

  it('are sent right away while online, and sent again after a fault', async () => {
    const app = await world.ready();
    refuse(SAVE, 2, unavailable);
    expect(await app.captureLink()).toEqual({ state: 'waiting' });
    expect(app.offline.status().waiting).toBe(1);
    expect(world.server.captures).toEqual([]);
    await pass(10 * MINUTE);
    expect(world.server.captures).toHaveLength(1);
    await expectAllDone(app);
  });

  it('are refused when they cannot be written or have no owner', async () => {
    const app = await world.ready();
    await app.goOffline();
    world.outboxDisk.writing = Promise.reject(new Error('ENOSPC'));
    await expect(app.captureLink()).rejects.toThrow('ENOSPC');
    world.outboxDisk.writing = undefined;
    world.removeCookie();
    await settle();
    expect(app.offline.canCapture()).toBe(false);
    await expect(app.captureLink()).rejects.toThrow('Nobody is signed in.');
  });

  const fields = { intent: 'capture', idempotencyKey: 'k1', sourceUrl: LINK };

  it('from the page are kept with the key the page used', async () => {
    const app = await world.ready();
    // The first try arrives, but its answer does not.
    world.server.after = async () => {
      world.server.up = false;
      throw new TypeError('Failed to fetch');
    };
    const response = await app.request('/library.data', fields);
    expect(response.status).toBe(503);
    expect(app.offline.status().waiting).toBe(1);
    world.server.after = async () => {};
    await app.goOnline();
    expect(world.server.captures).toHaveLength(1);
    await expectAllDone(app);
  });

  it('from the page are not saved twice after a day offline', async () => {
    const app = await world.ready();
    world.server.after = async () => {
      world.server.up = false;
      throw new TypeError('Failed to fetch');
    };
    await app.request('/library.data', fields);
    world.server.after = async () => {};
    sleep(DAY + HOUR);
    await app.goOnline();
    await pass(HOUR);
    expect(world.server.captures).toHaveLength(1);
  });

  it('do not wait long when another one is on its way', async () => {
    const app = await world.ready();
    const slow = hold(SAVE);
    const first = app.captureLink();
    await settle();
    const second = app.captureLink();
    await settle();
    slow.release();
    await pass(2 * MINUTE);
    expect(world.server.captures).toHaveLength(2);
    expect(await first).toEqual({ state: 'saved', threadId: 'x' });
    expect(await second).toEqual({ state: 'saved', threadId: 'x' });
  });

  it('tell their window what became of them, and nobody else', async () => {
    const app = await world.ready();
    app.statuses.length = 0;
    expect(await app.captureLink()).toEqual({ state: 'saved', threadId: 'x' });
    await settle();
    // No "Sending 1 change…" and no "1 change needs your attention" beside it.
    expect(app.statuses).toEqual([]);
    expect(app.refreshPages).toHaveBeenLastCalledWith('capture');

    await app.goOffline();
    expect(await app.captureLink()).toEqual({ state: 'waiting' });
    expect(app.offline.status().waiting).toBe(1);
  });

  it('go back to their window when the server refuses them', async () => {
    const app = await world.ready();
    const limit = () => json({ error: { code: 'USAGE_LIMIT_EXCEEDED' } }, 429);
    refuse(SAVE, 1, limit);
    app.statuses.length = 0;
    expect(await app.captureLink()).toEqual({
      state: 'refused',
      reason: OUT_OF_NOTES,
    });
    expect(world.unsent()).toEqual([]);
    expect(app.offline.attention()).toEqual([]);
    expect(app.statuses).toEqual([]);

    // Without a window, the user finds it with the changes that need attention.
    refuse(SAVE, 1, limit);
    await app.captureLink(() => false);
    expect(app.offline.attention()).toMatchObject([{ reason: OUT_OF_NOTES }]);
    expect(app.offline.status().attention).toBe(1);
  });

  it('wait on this computer when the server takes too long', async () => {
    const app = await world.ready();
    const slow = hold(SAVE);
    const result = app.captureLink();
    await pass(9 * SECOND);
    expect(app.offline.status().waiting).toBe(0);
    await pass(2 * SECOND);
    expect(await result).toEqual({ state: 'waiting' });
    expect(app.offline.status().waiting).toBe(1);
    slow.release();
    await expectAllDone(app);
    expect(world.server.captures).toHaveLength(1);
  });

  it('wait on this computer when the connection turns out to be gone', async () => {
    const app = await world.ready();
    world.server.up = false;
    expect(await app.captureLink()).toEqual({ state: 'waiting' });
    expect(app.offline.status()).toMatchObject({ offline: true, waiting: 1 });
  });
});

describe('what quick capture can show', () => {
  it('is the form while it is known who is signed in', async () => {
    const app = await world.ready();
    expect(await app.offline.captureAccess()).toBe('form');
  });

  it('is found out when the app has only just started', async () => {
    const app = await world.launch();
    expect(app.offline.canCapture()).toBe(false);
    expect(await app.offline.captureAccess()).toBe('form');
    expect(app.onSignedIn).toHaveBeenCalledOnce();
  });

  it('is the sign-in page for somebody who is signed out', async () => {
    world.removeCookie();
    const app = await world.launch();
    expect(await app.offline.captureAccess()).toBe('sign-in');
    world.server.sessions.delete('anna-2');
    world.signIn('anna-2');
    await settle();
    expect(await app.offline.captureAccess()).toBe('sign-in');
    expect(app.onSignedIn).not.toHaveBeenCalled();
  });

  it('is still the form while the answer does not come', async () => {
    const app = await world.launch();
    hold(SESSION);
    const access = app.offline.captureAccess();
    await pass(3 * SECOND);
    // The share page would not load either, and only the form says why.
    expect(await access).toBe('form');
    expect(app.offline.canCapture()).toBe(false);
  });
});

describe('reconnecting with edits', () => {
  // The page keeps saving while the shell is busy. Whatever it is busy with, no text is lost.
  it.each([
    ['the sign-in is checked', SESSION],
    ['the note is read', READER],
    ['the note is saved', PATCH],
    ['the note is read again', `GET /library/t/${THREAD}.data`],
  ])('sends an edit that arrives while %s', async (_, step) => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    // The first one only finds out that Notesploy is back.
    let skip = step === SESSION ? 1 : 0;
    const held = hold(step);
    const wait = world.server.before;
    world.server.before = async (label) => {
      if (label === step && skip-- > 0) return undefined;
      return wait(label);
    };
    await app.goOnline();
    await held.arrived;
    expect(world.handled()).toBe(true);
    expect(await app.page.type('Oolong, no sugar')).toMatchObject({ ok: true });
    held.release();
    await pass(5 * SECOND);
    expect(world.server.note.text).toBe('Oolong, no sugar');
    expect(app.page.text).toBe('Oolong, no sugar');
    expect(world.server.history).not.toContain('');
    await expectAllDone(app);
  });

  it('sends an edit that arrives while the pages are refreshed', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    const refresh = gate();
    app.refreshPages.mockImplementationOnce(() => refresh.opened);
    await app.goOnline();
    await app.page.type('Oolong, no sugar');
    refresh.open();
    await settle();
    expect(world.server.note.text).toBe('Oolong, no sugar');
    await expectAllDone(app);
  });

  it('keeps up with someone who goes on typing', async () => {
    const app = await world.ready();
    await app.goOffline();
    world.server.before = () =>
      new Promise((resolve) => setTimeout(() => resolve(), 150));
    world.server.up = true;
    app.offline.checkConnection();
    let text = 'Tea';
    for (let word = 1; word <= 60; word++) {
      text += ` ${word}`;
      const saved = app.page.type(text);
      await pass(900);
      expect(await saved).toMatchObject({ ok: true });
    }
    await pass(5 * MINUTE);
    expect(world.server.note.text).toBe(text);
    // Every save was built on the one before it.
    const { history } = world.server;
    expect(
      history.slice(2).every((now, i) => now.startsWith(history[i + 1])),
    ).toBe(true);
    await expectAllDone(app);
  });

  it('sends an edit that is being written at the last moment', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    const refresh = gate();
    app.refreshPages.mockImplementationOnce(() => refresh.opened);
    await app.goOnline();
    const disk = gate();
    world.outboxDisk.writing = disk.opened;
    const saved = app.page.type('Oolong, no sugar');
    await settle();
    refresh.open();
    await settle();
    world.outboxDisk.writing = undefined;
    disk.open();
    expect(await saved).toMatchObject({ ok: true });
    await pass(HOUR);
    expect(world.server.note.text).toBe('Oolong, no sugar');
  });

  it('takes the next save of a page that has not seen the new revision yet', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    await app.goOnline();
    expect(world.server.note).toEqual({ text: 'Oolong', revision: 2 });
    // The editor had this save ready before the refreshed page reached it.
    app.page.revision = 1;
    expect(await app.page.type('Oolong, hot')).toMatchObject({ ok: true });
    await settle();
    expect(world.server.history).toEqual([
      'Green tea',
      'Oolong',
      'Oolong, hot',
    ]);
    await expectAllDone(app);
  });

  it('leaves a note alone that was changed somewhere else', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Mine');
    world.server.change('Theirs');
    await app.goOnline();
    expect(world.server.history).toEqual(['Green tea', 'Theirs']);
    expect(app.page.text).toBe('Theirs');
    expect(app.offline.status()).toEqual({
      offline: false,
      waiting: 0,
      attention: 1,
    });
    // An edit that waits for a decision does not keep the page from the network.
    await pass(4 * SECOND);
    expect(world.handled()).toBe(false);
    const [mine] = app.offline.attention();
    expect(mine).toMatchObject({ text: 'Mine', otherText: 'Theirs' });

    expect(await app.offline.useMine(mine.id)).toBe('done');
    expect(world.server.note.text).toBe('Mine');
    expect(app.page.text).toBe('Mine');
    await expectAllDone(app);
  });

  it('still sees the other change when the page goes on typing', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Mine');
    world.server.change('Theirs');
    refuse(READER, 1, unavailable);
    await app.goOnline();
    // Not sent yet, but the pages have been refreshed.
    expect(app.page.text).toBe('Mine');
    await app.page.type('Mine, longer');
    await pass(5 * MINUTE);
    expect(world.server.history).toEqual(['Green tea', 'Theirs']);
    expect(app.offline.attention()).toMatchObject([
      { text: 'Mine, longer', otherText: 'Theirs' },
    ]);
  });

  it('still shows an edit that was sent just before a new loss', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    let saved = false;
    world.server.before = async () => {
      if (saved) world.server.up = false;
    };
    world.server.after = async (label) => {
      saved ||= label === PATCH;
    };
    await app.goOnline();
    expect(world.server.note.text).toBe('Oolong');
    expect(app.offline.status().offline).toBe(true);
    await app.page.load();
    expect(app.page.text).toBe('Oolong');
  });
});

describe('an editor that stays open', () => {
  /** What the refresh script does: nothing is read again while somebody is editing. */
  const open = (app: App) => {
    app.page.isEditing = true;
    app.refreshPages.mockImplementation(async () => {
      if (!app.page.isEditing) await app.page.load();
    });
  };

  it('goes on saving on a revision from before its own last save', async () => {
    const app = await world.ready();
    open(app);
    await app.goOffline();
    await app.page.type('Oolong');
    await app.goOnline();
    expect(world.server.note).toEqual({ text: 'Oolong', revision: 2 });
    expect(app.page.revision).toBe(1);
    // Long after the shell has stepped aside, so the server refuses this one at first.
    await pass(HOUR);
    expect(world.handled()).toBe(false);
    expect(await app.page.type('Oolong, hot')).toMatchObject({ ok: true });
    await pass(10 * SECOND);
    expect(await app.page.type('Oolong, hot, sweet')).toMatchObject({
      ok: true,
    });
    await pass(10 * SECOND);
    expect(world.server.history).toEqual([
      'Green tea',
      'Oolong',
      'Oolong, hot',
      'Oolong, hot, sweet',
    ]);
    await expectAllDone(app);
  });

  it('never replaces what another device has written, however long it goes on', async () => {
    const app = await world.ready();
    open(app);
    await app.goOffline();
    await app.page.type('Mine');
    world.server.change('Theirs');
    await app.goOnline();
    let text = 'Mine';
    for (let word = 1; word <= 20; word++) {
      text += ` ${word}`;
      expect(await app.page.type(text)).toMatchObject({ ok: true });
      // As after any save: the page reads its data again, open editor or not.
      await app.page.load();
      await pass(word % 3 === 0 ? 10 * SECOND : 900);
      // Something else on the page was changed, which reads everything once more.
      if (word % 2 === 0) await app.page.load();
    }
    await pass(MINUTE);
    expect(world.server.history).toEqual(['Green tea', 'Theirs']);
    // One question, about all of it.
    expect(app.offline.attention()).toMatchObject([
      { text, otherText: 'Theirs' },
    ]);
    const [{ id }] = app.offline.attention();
    expect(await app.offline.keepOther(id)).toBe('done');
    expect(world.server.note.text).toBe('Theirs');
    await expectAllDone(app);
  });

  it('is asked about a change it meets while online, too', async () => {
    const app = await world.ready();
    open(app);
    world.server.change('Theirs');
    expect(await app.page.type('Mine')).toMatchObject({ ok: true });
    await pass(10 * SECOND);
    expect(world.server.history).toEqual(['Green tea', 'Theirs']);
    expect(app.offline.attention()).toMatchObject([
      { text: 'Mine', otherText: 'Theirs' },
    ]);
  });

  it('is asked, too, when the page reads the change before the next save', async () => {
    const app = await world.ready();
    open(app);
    await app.page.type('Mine');
    world.server.change('Theirs');
    await app.page.load();
    expect(await app.page.type('Mine, longer')).toMatchObject({ ok: true });
    await pass(10 * SECOND);
    expect(world.server.note.text).toBe('Theirs');
    expect(app.offline.attention()).toMatchObject([
      { text: 'Mine, longer', otherText: 'Theirs' },
    ]);
  });

  it('is asked, too, when it was opened while the page was being read', async () => {
    const app = await world.ready();
    world.server.change('Theirs');
    await app.page.load(() => (app.page.isEditing = true));
    await app.page.type('Green tea, hot');
    await pass(10 * SECOND);
    expect(world.server.note.text).toBe('Theirs');
    expect(app.offline.attention()).toMatchObject([
      { text: 'Green tea, hot', otherText: 'Theirs' },
    ]);
  });

  it('does not take a change back to an earlier text for its own save', async () => {
    const app = await world.ready();
    await app.page.type('Bread');
    world.server.change('Bread, milk');
    await app.page.load();
    world.server.change('Bread');
    await app.page.type('Bread, milk, eggs');
    await pass(10 * SECOND);
    expect(world.server.note.text).toBe('Bread');
    expect(app.offline.attention()).toMatchObject([
      { text: 'Bread, milk, eggs', otherText: 'Bread' },
    ]);
  });

  it('goes on from the other version without bringing the old question into the note', async () => {
    const app = await world.ready();
    world.server.change('Theirs');
    await app.page.type('Mine');
    await pass(10 * SECOND);
    // Decided later. The page shows their version meanwhile.
    expect(app.offline.attention()).toHaveLength(1);
    await app.page.load();
    expect(app.page).toMatchObject({ text: 'Theirs', revision: 2 });
    open(app);
    for (const text of ['Theirs, one', 'Theirs, one, two']) {
      await app.page.type(text);
      await app.page.load();
      expect(app.page.read.text).toBe(text);
    }
    await pass(10 * SECOND);
    expect(world.server.note.text).toBe('Theirs, one, two');
    expect(app.offline.attention()).toMatchObject([
      { text: 'Mine', otherText: 'Theirs' },
    ]);
  });

  it('hears of a conflict from the page itself when nothing can be kept', async () => {
    const app = await world.ready();
    world.server.change('Theirs');
    world.signIn('anna-2');
    const answer = await app.page.type('Mine');
    expect(answer).toMatchObject({ error: 'This content changed.' });
  });

  // Weeks of one note, typed here and changed on another device, over a network that comes and
  // goes. Every text the page was told is saved must be somewhere, and nobody's words are replaced
  // by someone who has not seen them.
  it('loses and overwrites nothing in 60 random weeks', async () => {
    for (let seed = 1; seed <= 60; seed++) {
      world = createWorld();
      let state = seed;
      const random = () => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return state / 2_147_483_648;
      };
      const app = await world.ready();
      open(app);
      const { page } = app;
      const { server } = world;
      let words = 0;
      const told: string[] = [];
      const seen = new Set([server.note.text]);
      const byOthers = new Set<string>();
      const where = `seed ${seed}`;

      const reload = async () => {
        page.reset();
        await page.load().catch(() => {});
        seen.add(page.text);
        page.isEditing = true;
      };
      for (let turn = 0; turn < 50; turn++) {
        const roll = random();
        if (roll < 0.45) {
          const text = `${page.text} w${++words}`;
          const answer = await page.type(text).catch(() => ({ ok: false }));
          // The editor shows the text either way.
          page.text = text;
          if (answer.ok) told.push(text);
          if (random() < 0.5 && world.handled()) {
            await page.load().catch(() => {});
          }
        } else if (roll < 0.55) {
          const text = `phone ${++words}`;
          byOthers.add(text);
          server.change(text);
        } else if (roll < 0.65) {
          server.up = false;
        } else if (roll < 0.8) {
          await app.goOnline();
        } else if (roll < 0.85) {
          let left = 2;
          server.after = async (label) => {
            if (!/PATCH|POST/.test(label) || left-- <= 0) return;
            throw new TypeError('Failed to fetch');
          };
        } else if (roll < 0.9) {
          await reload();
        }
        await pass(
          [100, 900, 4 * SECOND, 2 * MINUTE][Math.floor(random() * 4)],
        );
        // The web app reads the page again for reasons of its own, open editor or not.
        if (random() < 0.3) await page.load().catch(() => {});
      }
      server.after = async () => {};
      await app.goOnline();
      await pass(3 * HOUR);

      const aside = app.offline
        .attention()
        .map((item) => (item.kind === 'note' ? item.text : ''));
      const everywhere = [...server.history, ...aside];
      for (const text of told) {
        expect(
          everywhere.some((other) => other.startsWith(text)),
          `${where}: "${text}" is gone`,
        ).toBe(true);
      }
      server.history.forEach((text, index) => {
        const replaced = server.history[index - 1];
        if (index === 0 || byOthers.has(text) || !byOthers.has(replaced))
          return;
        expect(seen.has(replaced), `${where}: "${replaced}" went unseen`).toBe(
          true,
        );
      });
      expect(
        world.unsent().filter((item) => item.state === 'waiting'),
        where,
      ).toEqual([]);
      await app.offline.close();
    }
  }, 60_000);
});

describe('several windows', () => {
  const open = (app: App, path: string) =>
    app.request(path, undefined, 'text/html');

  it('gives each window the page that it asked for', async () => {
    const app = await world.ready();
    await app.goOffline();
    await open(app, '/library?view=saved');
    await open(app, `/library/t/${THREAD}`);
    const { takePendingPath } = app.offline;
    expect(takePendingPath(['/library'])).toBeUndefined();
    expect(takePendingPath(['/library?view=saved'])).toBe(
      '/library?view=saved',
    );
    expect(takePendingPath(['/library?view=saved'])).toBeUndefined();
    expect(takePendingPath()).toBe(`/library/t/${THREAD}`);
  });

  it('brings a second window up to date that opened from the copy', async () => {
    const app = await world.ready();
    // Notesploy is lost and found again while the second window loads.
    await app.goOffline();
    await app.openLibrary();
    await app.goOnline();
    await pass(10 * SECOND);
    app.refreshPages.mockClear();
    app.offline.opened(false);
    await settle();
    expect(app.refreshPages).toHaveBeenCalledTimes(1);
    app.offline.opened(false);
    await settle();
    expect(app.refreshPages).toHaveBeenCalledTimes(1);
  });
});

describe('the same note in two windows', () => {
  const twoWindows = async () => {
    const app = await world.ready();
    const other = app.openPage();
    await other.load();
    return { app, other };
  };

  it('goes on in one window with what was typed in the other', async () => {
    const { app, other } = await twoWindows();
    await app.goOffline();
    await app.page.type('Green tea, hot');
    // The shell refreshes the other window soon after.
    await other.load();
    expect(other.text).toBe('Green tea, hot');
    await other.type('Green tea, hot and sweet');
    await app.page.load();
    await app.page.type('Green tea, hot and sweet, please');
    expect(world.unsent()).toHaveLength(1);
    await app.goOnline();
    await expectAllDone(app);
    expect(world.server.note.text).toBe('Green tea, hot and sweet, please');
  });

  it('says that a note was kept, so that the other window can show it', async () => {
    const { app } = await twoWindows();
    await app.page.type('Green tea, hot');
    expect(app.onNoteKept).not.toHaveBeenCalled();
    await app.goOffline();
    await app.page.type('Green tea, hot and sweet');
    expect(app.onNoteKept).toHaveBeenCalledTimes(1);
  });

  it('never replaces a text unseen, offline', async () => {
    const { app, other } = await twoWindows();
    await app.goOffline();
    other.isEditing = true;
    await app.page.type('From the first');
    // Its editor was open the whole time, and keeps its own text.
    await other.load();
    await other.type('From the second');
    await other.type('From the second, too');
    await app.goOnline();
    expect(world.server.note.text).toBe('From the first');
    expect(app.offline.attention()).toMatchObject([
      { text: 'From the second, too', otherText: 'From the first' },
    ]);
  });

  it('nor when the first text has reached the server already', async () => {
    const { app, other } = await twoWindows();
    await app.goOffline();
    other.isEditing = true;
    await app.page.type('From the first');
    await app.goOnline();
    expect(world.server.note.text).toBe('From the first');
    await other.type('From the second');
    await settle();
    expect(world.server.note.text).toBe('From the first');
    expect(app.offline.attention()).toMatchObject([
      { text: 'From the second', otherText: 'From the first' },
    ]);
  });
});

describe('a decision between two versions', () => {
  const inConflict = async (mine = 'Mine') => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type(mine);
    world.server.change('Theirs');
    await app.goOnline();
    const [item] = app.offline.attention();
    return { app, item };
  };

  it('knows the title of the note from the copy', async () => {
    const { app, item } = await inConflict();
    expect(item).not.toHaveProperty('title', expect.anything());
    expect(await app.offline.titleOf(item)).toBe('Teas of the world');
  });

  it('can keep both, and the page shows them', async () => {
    const { app, item } = await inConflict();
    expect(await app.offline.keepBoth(item.id)).toBe('done');
    expect(app.page.text).toBe('Theirs\n\n---\n\nMine');
    expect(world.server.note.text).toBe(app.page.text);
    await expectAllDone(app);
  });

  it('keeps the version that was given up for its owner, without counting it', async () => {
    const { app, item } = await inConflict();
    expect(await app.offline.keepOther(item.id)).toBe('done');
    expect(app.offline.status()).toMatchObject({ waiting: 0, attention: 0 });
    expect(app.offline.kept()).toMatchObject([{ text: 'Mine' }]);
    await app.offline.close();
    const next = await world.launch();
    expect(next.offline.kept()).toMatchObject([{ text: 'Mine' }]);
    world.signIn('ben-1');
    expect(next.offline.kept()).toEqual([]);
    await pass(MINUTE);
    expect(next.offline.kept()).toEqual([]);
  });

  it('is answered at once without a connection, and nothing changes', async () => {
    const { app, item } = await inConflict();
    await app.goOffline();
    world.server.log.length = 0;
    for (const choice of ['useMine', 'keepOther', 'keepBoth'] as const) {
      expect(await app.offline[choice](item.id)).toBe('unreachable');
    }
    expect(world.server.log).toEqual([]);
    expect(app.offline.attention()).toHaveLength(1);
  });

  it('finds out that the connection is gone', async () => {
    const { app, item } = await inConflict();
    world.server.up = false;
    expect(await app.offline.useMine(item.id)).toBe('unreachable');
    expect(app.offline.status().offline).toBe(true);
  });

  it('asks for a sign-in when the session has ended', async () => {
    const { app, item } = await inConflict();
    world.server.sessions.delete('anna-1');
    expect(await app.offline.useMine(item.id)).toBe('sign-in');
    expect(world.unsent()).toMatchObject([
      { text: 'Mine', otherText: 'Theirs', state: 'conflict' },
    ]);
  });

  it('does not wait for a page that takes its time', async () => {
    const { app, item } = await inConflict();
    app.refreshPages.mockImplementationOnce(() => new Promise(() => {}));
    const decided = vi.fn();
    void app.offline.useMine(item.id).then(decided);
    await pass(2 * SECOND);
    expect(decided).toHaveBeenCalledWith('done');
  });
});

describe('a request that gets no useful answer', () => {
  it('is met by the shell the second time, although Notesploy answers again', async () => {
    const app = await world.ready();
    // One dropped request, and an answer to the very next question.
    expect(await app.offline.requestFailed(false)).toBe(true);
    await pass(SECOND);
    expect(app.offline.status().offline).toBe(false);
    expect(world.handled()).toBe(true);
    await pass(3 * SECOND);
    await expectAllDone(app);
  });

  it('does not take the app offline while Notesploy answers', async () => {
    const app = await world.ready();
    expect(await app.offline.requestFailed(true)).toBe(false);
    expect(app.offline.status().offline).toBe(false);
  });

  it('does when Notesploy does not answer either', async () => {
    const app = await world.ready();
    world.server.up = false;
    expect(await app.offline.requestFailed(true)).toBe(true);
    expect(app.offline.status().offline).toBe(true);
  });
});

describe('what is said about the connection', () => {
  it('tells a missing network from a missing answer', async () => {
    const app = await world.ready();
    await app.goOffline();
    // The system sees a network, so it must be Notesploy, or something on the way.
    expect(app.offline.status().networkUp).toBe(true);
    // The page hears first that the network is gone.
    app.offline.networkChanged(false);
    expect(app.statuses.at(-1)).toMatchObject({ networkUp: false });
    // By now the system says so too.
    world.isNetworkUp = false;
    await pass(10 * SECOND);
    expect(app.offline.status().networkUp).toBe(false);
    world.isNetworkUp = true;
    app.offline.networkChanged(true);
    expect(app.statuses.at(-1)).toMatchObject({ networkUp: true });
  });

  it('does not take the word of the page for ever', async () => {
    const app = await world.ready();
    world.server.up = false;
    app.offline.networkChanged(false);
    expect(app.offline.status()).toMatchObject({
      offline: true,
      networkUp: false,
    });
    // Closed before the network came back, it never said so.
    await pass(6 * SECOND);
    expect(app.statuses.at(-1)).toMatchObject({ networkUp: true });
  });

  it('comes back when the page hears of a network', async () => {
    const app = await world.ready();
    app.offline.networkChanged(false);
    await settle();
    app.offline.networkChanged(true);
    await settle();
    expect(app.offline.status().offline).toBe(false);
    expect(app.offline.status()).not.toHaveProperty('networkUp');
  });

  it('says when Notesploy is asked again', async () => {
    const app = await world.ready();
    await app.goOffline();
    const { nextTryAt } = app.statuses.at(-1)!;
    expect(nextTryAt).toBeGreaterThan(Date.now());
    await pass(nextTryAt! - Date.now());
    expect(app.statuses.at(-1)!.nextTryAt).toBeGreaterThan(nextTryAt!);
    await app.goOnline();
    expect(app.offline.status().nextTryAt).toBeUndefined();
  });

  it('says once that everything has been sent', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    app.statuses.length = 0;
    await app.goOnline();
    await pass(5 * SECOND);
    const said = app.statuses.filter(({ allSent }) => allSent);
    expect(said).toEqual([
      { offline: false, waiting: 0, attention: 0, allSent: true },
    ]);
    expect(app.offline.status()).not.toHaveProperty('allSent');
  });

  it('does not say so of changes that are only out of sight', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    app.statuses.length = 0;
    world.signOut();
    await pass(MINUTE);
    expect(app.offline.status().waiting).toBe(0);
    expect(world.unsent()).toHaveLength(1);
    expect(app.statuses.some(({ allSent }) => allSent)).toBe(false);
  });
});

describe('the offline screen and slow notes', () => {
  it('can ask whether Notesploy is there', async () => {
    const app = await world.ready();
    expect(await app.offline.reach()).toBe('yes');
    refuse(SESSION, 1, unavailable);
    expect(await app.offline.reach()).toBe('server');
    // The sign-in page of a hotel.
    refuse(SESSION, 1, () => new Response('<h1>Welcome</h1>'));
    expect(await app.offline.reach()).toBe('no');
    world.server.up = false;
    await expect(app.offline.reach()).rejects.toThrow('Failed to fetch');
    // Only a question: nothing has changed for the page.
    expect(app.offline.status().offline).toBe(false);
  });

  it('get a note from the copy while the server is still silent', async () => {
    const app = await world.ready();
    const page = await app.offline.storedNote(NOTE_DATA);
    const { thread } = decode(page!)['routes/library.thread'].data;
    expect(thread.notes[0].text).toBe('Green tea');
    expect(await app.offline.storedNote('/library.data')).toBeUndefined();
    expect(
      await app.offline.storedNote(`https://example.com${NOTE_DATA}`),
    ).toBeUndefined();
    expect(await app.offline.storedNote('http://[')).toBeUndefined();
    expect(world.server.log).toEqual([]);
    expect(app.offline.isAnswering()).toBe(false);
  });
});

describe('a server that fails while changes are sent', () => {
  it('keeps the edit, goes on answering, and tries again', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    refuse(READER, 3, unavailable);
    await app.goOnline();
    expect(app.offline.status()).toMatchObject({ offline: false, waiting: 1 });
    expect(world.handled()).toBe(true);
    // The server's own page is shown, with the edit it does not have.
    expect(app.page.text).toBe('Oolong');
    await app.page.type('Oolong, no sugar');
    // Each fault doubles the wait: one, two and four minutes.
    await pass(8 * MINUTE);
    expect(world.server.history).toEqual(['Green tea', 'Oolong, no sugar']);
    await expectAllDone(app);
  });

  it('asks less and less often about a note that always fails', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    refuse(READER, Infinity, unavailable);
    await app.goOnline();
    world.server.log.length = 0;
    await pass(HOUR);
    const asked = (what: string) =>
      world.server.log.filter((entry) => entry.endsWith(what)).length;
    expect(asked(READER)).toBeLessThan(8);
    // The copy is kept up to date meanwhile, but not all the time.
    expect(asked('GET /api/threads')).toBeGreaterThan(3);
    expect(asked('GET /api/threads')).toBeLessThan(20);
    expect(app.offline.status().waiting).toBe(1);

    await pass(3 * HOUR);
    expect(app.offline.attention()).toMatchObject([{ text: 'Oolong' }]);
    expect(world.handled()).toBe(false);
    world.server.before = async () => {};
    await app.offline.tryAgain(app.offline.attention()[0].id);
    await settle();
    expect(world.server.note.text).toBe('Oolong');
    await expectAllDone(app);
  });

  it('does not claim that everything was sent when nobody is signed in any more', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    world.removeCookie();
    await app.goOnline();
    await settle();
    expect(app.offline.status()).toMatchObject({ waiting: 0, signInToSend: 1 });
    expect(await app.offline.tryNow(MINUTE)).toBe(false);
  });

  it('says when it tries again, and tries at once when asked to', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    refuse(READER, 4, unavailable);
    await app.goOnline();
    await pass(4 * MINUTE);
    const { nextTryAt = 0 } = app.offline.status();
    expect(nextTryAt - Date.now()).toBeGreaterThan(2 * MINUTE);
    expect(app.statuses.at(-1)).toMatchObject({ waiting: 1, nextTryAt });

    expect(await app.offline.tryNow(MINUTE)).toBe(false);
    // The waits start over.
    const next = app.offline.status().nextTryAt ?? 0;
    expect(next - Date.now()).toBe(MINUTE);
    expect(await app.offline.tryNow(MINUTE)).toBe(true);
    expect(world.server.note.text).toBe('Oolong');
    await expectAllDone(app);
  });

  it('says so as well when not even the sign-in can be checked', async () => {
    const app = await world.ready();
    refuse(SESSION, 2, unavailable);
    await app.captureLink();
    await settle();
    expect(app.offline.status().nextTryAt).toBe(Date.now() - 1 + MINUTE);
    await pass(3 * MINUTE);
    expect(world.server.captures).toHaveLength(1);
    await expectAllDone(app);
  });

  it('says that it is sending while it is', async () => {
    const app = await world.ready();
    refuse(SAVE, 1, unavailable);
    await app.captureLink();
    await settle();
    expect(app.offline.status().nextTryAt).toBeDefined();
    const held = hold(SAVE);
    await pass(MINUTE);
    await held.arrived;
    expect(app.statuses.at(-1)).toMatchObject({ waiting: 1 });
    expect(app.statuses.at(-1)?.nextTryAt).toBeUndefined();
    held.release();
    await settle();
    expect(app.offline.status().waiting).toBe(0);
  });

  it('does not read a note again after every second of typing', async () => {
    const app = await world.ready();
    for (let second = 1; second <= 30; second++) {
      await app.page.type(`Oolong ${second}`);
      app.offline.pageChanged(`/library/t/${THREAD}.data`);
      await pass(SECOND);
    }
    const asked = () =>
      world.server.log.filter((entry) => entry.includes(`GET /library/t/`));
    expect(asked()).toEqual([]);
    await pass(20 * SECOND);
    expect(asked().length).toBeGreaterThan(0);
    await expectAllDone(app);
  });

  it('waits as long as the server asks for', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    refuse(READER, 1, () => json({}, 429, { 'retry-after': '600' }));
    await app.goOnline();
    await pass(9 * MINUTE);
    expect(world.server.note.text).toBe('Green tea');
    await pass(2 * MINUTE);
    expect(world.server.note.text).toBe('Oolong');
    await expectAllDone(app);
  });

  it('is offline again when the connection drops, and starts over', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    world.server.after = async (label) => {
      if (label !== PATCH) return;
      world.server.up = false;
      throw new TypeError('Failed to fetch');
    };
    await app.goOnline();
    expect(app.offline.status()).toMatchObject({ offline: true, waiting: 1 });
    await app.page.load();
    expect(app.page.text).toBe('Oolong');
    world.server.after = async () => {};
    world.server.up = true;
    await pass(75 * SECOND);
    // It had arrived after all.
    expect(world.server.history).toEqual(['Green tea', 'Oolong']);
    await expectAllDone(app);
  });

  it('gets over a sign-in check that fails', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    let checks = 0;
    world.server.before = async (label) =>
      // The first one is the question whether Notesploy is back.
      label === SESSION && ++checks === 2 ? unavailable() : undefined;
    await app.goOnline();
    expect(checks).toBe(2);
    expect(world.handled()).toBe(true);
    await pass(2 * MINUTE);
    expect(world.server.note.text).toBe('Oolong');
    await expectAllDone(app);
  });

  it('gets over a page that cannot be refreshed', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    app.refreshPages.mockRejectedValueOnce(new Error('The window is gone.'));
    await app.goOnline();
    await pass(2 * MINUTE);
    expect(world.server.note.text).toBe('Oolong');
    await expectAllDone(app);
  });

  it('tries again after a single 401', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    refuse(READER, 1, () => json({ error: { code: 'UNAUTHORIZED' } }, 401));
    await app.goOnline();
    await pass(HOUR);
    expect(world.server.note.text).toBe('Oolong');
  });

  it('is not offline for ever after a short loss at the end', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.captureLink();
    const slow = hold(SAVE);
    await app.goOnline();
    await slow.arrived;
    // One request of the page fails. Seconds later Notesploy answers again.
    app.offline.connectionLost();
    await pass(10 * SECOND);
    slow.release();
    await pass(HOUR);
    expect(world.server.captures).toHaveLength(1);
    expect(app.offline.status().offline).toBe(false);
  });

  it('sends an edit made during a short loss', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.captureLink();
    const refresh = gate();
    app.refreshPages.mockImplementationOnce(() => refresh.opened);
    const slow = hold(SAVE);
    await app.goOnline();
    app.offline.connectionLost();
    await app.page.type('Oolong');
    await pass(10 * SECOND);
    refresh.open();
    await slow.arrived;
    await settle();
    slow.release();
    await pass(HOUR);
    expect(world.server.note.text).toBe('Oolong');
  });
});

describe('changes that wait when the app is already online', () => {
  it('are sent after a start that could not use the copy', async () => {
    world.server.before = async (label) =>
      label === 'GET /library' ? unavailable() : undefined;
    const first = await world.launch();
    first.offline.opened();
    await pass(5 * SECOND);
    await first.page.load();
    await first.goOffline();
    expect(await first.page.type('Oolong')).toMatchObject({ ok: true });
    await first.offline.close();

    world.server.up = true;
    const app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(false);
    app.offline.opened();
    await pass(HOUR);
    await app.offline.close();
    expect(world.server.note.text).toBe('Oolong');
  });

  it('are sent after a new sign-in that took two checks', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    sleep(8 * DAY);
    world.removeCookie('expired');
    await app.goOnline();
    expect(world.unsent()).toHaveLength(1);
    world.server.sessionEnds = Date.now() + 7 * DAY;
    refuse(SESSION, 1, unavailable);
    world.signIn('anna-2');
    await pass(HOUR);
    expect(world.server.note.text).toBe('Oolong');
  });

  it('are sent after a start with a failed sign-in check', async () => {
    const first = await world.launch({ keepCopy: false });
    first.offline.opened();
    await settle();
    await first.goOffline();
    await first.captureLink();
    await first.offline.close();

    world.server.up = true;
    refuse(SESSION, 1, unavailable);
    const app = await world.launch({ keepCopy: false });
    app.offline.opened();
    await pass(HOUR);
    expect(world.server.captures).toHaveLength(1);
  });
});

describe('a link that the month has no room for', () => {
  const outOfNotes = () =>
    json({ error: { code: 'USAGE_LIMIT_EXCEEDED' } }, 429);

  it('can still be saved as a bookmark', async () => {
    const app = await world.ready();
    refuse(SAVE, Infinity, outOfNotes);
    // Its form is closed, so the text is only in the outbox.
    void app.captureLink(() => false);
    await settle();
    const [item] = app.offline.attention();
    let bookmark: string | undefined;
    world.server.before = async (label) => {
      if (label !== 'POST /api/threads/bookmarks') return;
      bookmark = label;
      return json({ threadId: 'x' }, 201);
    };
    await app.offline.saveAsBookmark(item.id);
    await settle();
    expect(bookmark).toBeDefined();
    expect(app.offline.attention()).toEqual([]);
    expect(world.stored()).toEqual([]);
  });

  it('loses no text that was saved with it', async () => {
    const app = await world.ready();
    refuse(SAVE, Infinity, outOfNotes);
    const body = {
      kind: 'highlight',
      pastedText: 'A passage',
      sourceUrl: LINK,
    };
    void app.offline.capture({ mode: 'note', body }, () => false);
    await settle();
    await app.goOffline();
    await app.offline.saveAsBookmark(app.offline.attention()[0].id);
    expect(world.stored()).toMatchObject([
      { state: 'kept', body: { pastedText: 'A passage' } },
      { state: 'waiting', mode: 'bookmark', body: { sourceUrl: LINK } },
    ]);
  });
});

describe('changes that wait for a new sign-in', () => {
  const withChange = async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    return app;
  };

  it('are counted when the session ran out, also after a restart', async () => {
    const app = await withChange();
    sleep(8 * DAY);
    world.removeCookie('expired');
    await app.goOnline();
    expect(app.offline.status()).toEqual({
      offline: false,
      waiting: 0,
      attention: 0,
      signInToSend: 1,
    });
    await app.offline.close();
    const next = await world.launch();
    next.offline.openFromCopy();
    next.offline.opened();
    await pass(10 * SECOND);
    expect(next.offline.status().signInToSend).toBe(1);

    world.server.sessionEnds = Date.now() + 7 * DAY;
    world.signIn('anna-2');
    await pass(10 * SECOND);
    expect(world.server.note.text).toBe('Oolong');
    await expectAllDone(next);
  });

  it('are counted when the session was ended somewhere else', async () => {
    const app = await withChange();
    world.server.sessions.delete('anna-1');
    await app.goOnline();
    expect(app.offline.status().signInToSend).toBe(1);
    await pass(MINUTE);
    // The copy is gone by now, and the change is not.
    expect(world.copyDisk.files.size).toBe(0);
    expect(app.offline.status().signInToSend).toBe(1);
  });

  it('are not mentioned to anybody after a sign-out that was wanted', async () => {
    const app = await withChange();
    refuse(READER, Infinity, unavailable);
    await app.goOnline();
    app.offline.signingOut();
    world.signOut();
    await pass(MINUTE);
    expect(app.offline.status().signInToSend).toBeUndefined();
    expect(world.unsent()).toHaveLength(1);
  });

  it('are none of the business of the next account', async () => {
    const app = await withChange();
    world.server.sessions.delete('anna-1');
    await app.goOnline();
    world.signIn('ben-1');
    await pass(MINUTE);
    expect(app.offline.status().signInToSend).toBeUndefined();
    expect(app.offline.status().waiting).toBe(0);
  });
});

describe('signing out', () => {
  it('deletes the copy, and keeps unsent changes for their owner', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    const response = await app.request('/library.data', { intent: 'signout' });
    expect(response.headers.get('x-remix-redirect')).toBe('/login');
    await settle();
    expect(world.cookie()).toBeUndefined();
    expect(world.copyDisk.files.size).toBe(0);
    expect(app.onSignedOut).toHaveBeenCalled();
    expect(app.offline.canShowPages()).toBe(false);
    expect(app.offline.status().waiting).toBe(0);
    await expect(app.page.load()).rejects.toThrow('Failed to fetch');
    expect(world.unsent()).toHaveLength(1);

    await app.goOnline();
    expect(world.handled()).toBe(false);
    expect(world.server.note.text).toBe('Green tea');
    world.signIn('anna-2');
    await pass(10 * SECOND);
    expect(world.server.note.text).toBe('Oolong');
    expect(app.offline.summary().notes).toBe(1);
    await expectAllDone(app);
  });

  it('deletes the copy as soon as the page has signed out', async () => {
    const app = await world.ready();
    world.signOut();
    await settle();
    expect(world.copyDisk.files.size).toBe(0);
    expect(world.cacheCleared).toBe(1);
    expect(app.offline.canShowPages()).toBe(false);
    await pass(HOUR);
    expect(world.copyDisk.files.size).toBe(0);
    await expectAllDone(app);
  });

  it('steps aside when it happens while edits are waiting', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    refuse(READER, 1, unavailable);
    await app.goOnline();
    world.signOut();
    await pass(HOUR);
    world.signIn('ben-1');
    await pass(HOUR);
    expect(world.handled()).toBe(false);
    expect(app.offline.canShowPages()).toBe(true);
  });

  it('is remembered when the app is closed before the second answer', async () => {
    const app = await world.ready();
    world.server.sessions.delete('anna-1');
    await app.offline.syncNow();
    await app.offline.close();
    // Taken offline, the computer would otherwise show the notes for another month.
    world.server.up = false;
    const next = await world.launch();
    expect(next.offline.openFromCopy()).toBe(false);
    expect(next.offline.canShowPages()).toBe(false);
    next.offline.opened();
    sleep(HOUR);
    await next.goOnline();
    await pass(MINUTE);
    expect(world.copyDisk.files.size).toBe(0);
  });

  it('is believed when the server says it twice, not once', async () => {
    const app = await world.ready();
    world.server.sessions.delete('anna-1');
    expect(await app.offline.syncNow()).toBe(false);
    // Hidden at once, deleted only when it is certain.
    expect(app.offline.canShowPages()).toBe(false);
    expect(world.copyDisk.files.size).toBeGreaterThan(0);
    await pass(40 * SECOND);
    expect(world.copyDisk.files.size).toBe(0);
    expect(app.onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('is forgotten when the server says otherwise the second time', async () => {
    const app = await world.ready();
    world.server.sessions.delete('anna-1');
    await app.offline.syncNow();
    world.server.sessions.set('anna-1', 'anna');
    await pass(HOUR);
    expect(app.offline.canShowPages()).toBe(true);
    expect(app.onSignedOut).not.toHaveBeenCalled();
  });

  it('is not mistaken for a session that ran out on a computer with a slow clock', async () => {
    const app = await world.ready();
    // Five minutes to go by this clock, but the server's is ahead.
    vi.setSystemTime(world.server.sessionEnds - 5 * MINUTE);
    world.server.sessions.delete('anna-1');
    world.removeCookie('expired');
    await app.offline.syncNow();
    await pass(HOUR);
    expect(world.copyDisk.files.size).toBeGreaterThan(0);
    expect(app.onSignedOut).not.toHaveBeenCalled();
  });

  it('is not the same as a session that ran out', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    sleep(8 * DAY);
    world.removeCookie('expired');
    await settle();
    // Still readable, and still kept.
    await app.page.type('Oolong, no sugar');
    await app.page.load();
    expect(app.page.text).toBe('Oolong, no sugar');

    await app.goOnline();
    await pass(HOUR);
    expect(app.onSignedOut).not.toHaveBeenCalled();
    expect(app.offline.canShowPages()).toBe(false);
    expect(world.handled()).toBe(false);
    expect(world.copyDisk.files.size).toBeGreaterThan(0);

    world.server.sessionEnds = Date.now() + 7 * DAY;
    world.signIn('anna-2');
    await pass(10 * SECOND);
    expect(world.server.note.text).toBe('Oolong, no sugar');
    expect(app.offline.canShowPages()).toBe(true);
    await expectAllDone(app);
  });
});

describe('signing in as someone else', () => {
  const asBen = () =>
    world.server.log.filter((line) => line.startsWith('ben:'));

  it('never shows or sends the first account’s content', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    await app.captureLink();
    world.server.up = true;
    world.signIn('ben-1');
    // Before the server has said who this is, nobody's content is shown.
    expect(app.offline.canShowPages()).toBe(false);
    expect(app.offline.status().waiting).toBe(0);
    await app.goOnline();
    await pass(HOUR);
    expect(app.offline.attention()).toEqual([]);
    expect(app.offline.summary().notes).toBe(0);
    expect(world.server.note.text).toBe('Green tea');
    expect(world.server.captures).toEqual([]);
    expect(asBen().filter((line) => /PATCH|POST/.test(line))).toEqual([]);
    expect(world.unsent()).toHaveLength(2);
    expect(world.handled()).toBe(false);

    world.signIn('anna-2');
    await pass(HOUR);
    expect(world.server.note.text).toBe('Oolong');
    expect(world.server.captures).toMatchObject([{ user: 'anna' }]);
    await expectAllDone(app);
  });

  it('finishes a save for the account it began with', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    const held = hold(READER);
    await app.goOnline();
    await held.arrived;
    world.signIn('ben-1');
    await settle();
    held.release();
    await pass(MINUTE);
    expect(asBen().filter((line) => /PATCH|reader/.test(line))).toEqual([]);
    expect(world.server.note.text).toBe('Oolong');
    expect(world.handled()).toBe(false);
  });

  it('stops a sync that is running, and leaves nothing of it', async () => {
    const app = await world.ready();
    world.server.change('Secret');
    const held = hold(`GET /library/t/${THREAD}.data`);
    const sync = app.offline.syncNow();
    await held.arrived;
    world.signIn('ben-1');
    await settle();
    held.release();
    expect(await sync).toBe(false);
    await pass(HOUR);
    const stored = [...world.copyDisk.files.values()].join('\n');
    expect(stored).toContain('of ben');
    expect(stored).not.toContain('Secret');
    expect(stored).not.toContain('of anna');
  });

  it('is told apart from a new session of the same account', async () => {
    const app = await world.ready();
    world.signIn('anna-2');
    expect(app.offline.canShowPages()).toBe(false);
    await settle();
    expect(app.offline.canShowPages()).toBe(true);
    expect(app.onSignedOut).not.toHaveBeenCalled();
    // The copy now opens with the new cookie.
    await app.offline.close();
    const next = await world.launch();
    expect(next.offline.openFromCopy()).toBe(true);
  });

  it('is noticed while the old account is being written', async () => {
    const app = await world.ready();
    const disk = gate();
    world.copyDisk.writing = disk.opened;
    void app.offline.syncNow();
    await settle();
    world.server.up = false;
    world.signIn('ben-1');
    await settle();
    expect(app.offline.canShowPages()).toBe(false);
    world.copyDisk.writing = undefined;
    disk.open();
    await settle();
    expect(app.offline.canShowPages()).toBe(false);
  });
});

describe('the copy', () => {
  it('tells when an update has ended, complete or not', async () => {
    const app = await world.ready();
    app.onSynced.mockClear();
    expect(await app.offline.syncNow()).toBe(true);
    expect(app.onSynced).toHaveBeenCalledTimes(1);
    world.server.up = false;
    expect(await app.offline.syncNow()).toBe(false);
    expect(app.onSynced).toHaveBeenCalledTimes(2);
  });

  it('says that it is being updated only when the user asked for it', async () => {
    const app = await world.ready();
    await app.offline.syncNow();
    expect(app.statuses.some(({ updating }) => updating)).toBe(false);
    const update = app.offline.updateNow();
    expect(app.offline.status().updating).toBe(true);
    expect(await update).toBe(true);
    expect(app.offline.status().updating).toBeUndefined();
  });

  it('cannot be updated without a connection, and says so soon', async () => {
    const app = await world.ready();
    await app.goOffline();
    expect(await app.offline.updateNow()).toBe(false);
    expect(await app.offline.reconnect(SECOND)).toBe(false);
    expect(app.offline.status()).toMatchObject({ offline: true });
    world.server.up = true;
    expect(await app.offline.reconnect(SECOND)).toBe(true);
  });

  it('can be turned off, which deletes it but no unsent change', async () => {
    const app = await world.ready();
    await app.goOffline();
    await app.page.type('Oolong');
    await app.offline.setKeepCopy(false);
    expect(world.copyDisk.files.size).toBe(0);
    expect(app.offline.canShowPages()).toBe(false);
    // Kept, but it could not be shown after a reload, so the page keeps its notice.
    const answer = await app.page.type('Oolong, no sugar');
    expect(answer.ok).toBeUndefined();
    expect(answer.error).toContain('kept on this computer');

    await app.goOnline();
    await pass(HOUR);
    expect(world.server.note.text).toBe('Oolong, no sugar');
    expect(world.copyDisk.files.size).toBe(0);
    await expectAllDone(app);

    await app.offline.setKeepCopy(true);
    await settle();
    expect(app.offline.summary().notes).toBe(1);
  });

  it('does not come back when it is turned off during a sync', async () => {
    const app = await world.ready();
    world.server.change('Oolong');
    const held = hold(`GET /library/t/${THREAD}.data`);
    const sync = app.offline.syncNow();
    await held.arrived;
    await app.offline.setKeepCopy(false);
    held.release();
    expect(await sync).toBe(false);
    await pass(HOUR);
    expect(world.copyDisk.files.size).toBe(0);
  });

  it('is not needed to send what was kept before a restart', async () => {
    const first = await world.launch({ keepCopy: false });
    first.offline.opened();
    await settle();
    await first.page.load();
    await first.goOffline();
    await first.page.type('Oolong');
    await first.captureLink();
    await first.offline.close();

    world.server.up = true;
    const app = await world.launch({ keepCopy: false });
    expect(app.offline.openFromCopy()).toBe(false);
    app.offline.opened();
    await pass(MINUTE);
    expect(world.server.note.text).toBe('Oolong');
    expect(world.server.captures).toHaveLength(1);
    expect(world.copyDisk.files.size).toBe(0);
    await expectAllDone(app);
  });

  it('has a text at once that the page has saved online', async () => {
    const app = await world.ready();
    await app.page.type('Oolong');
    await app.goOffline();
    await app.page.load();
    expect(app.page).toMatchObject({ text: 'Oolong', revision: 2 });
  });

  it('follows a new setting within seconds', async () => {
    const app = await world.ready();
    app.offline.pageChanged('/api/account/preferences');
    world.server.log.length = 0;
    await pass(2 * SECOND);
    expect(world.server.log).toContain('anna: GET /library');
  });

  it('is updated less often while nobody uses the app', async () => {
    const app = await world.ready();
    world.isInUse = false;
    await app.offline.syncNow();
    world.server.log.length = 0;
    await pass(50 * MINUTE);
    expect(world.server.log).not.toContain('anna: GET /library');
    await pass(15 * MINUTE);
    expect(world.server.log).toContain('anna: GET /library');
  });

  it('is tried again soon while the app cannot open without a connection', async () => {
    refuse('GET /library', 1, unavailable);
    const app = await world.launch();
    app.offline.opened();
    await pass(5 * SECOND);
    expect(app.offline.canShowPages()).toBe(false);
    await pass(MINUTE);
    expect(app.offline.canShowPages()).toBe(true);
  });

  it('opens later when something was in the way at the start', async () => {
    await (await world.ready()).offline.close();
    const open = world.copyDisk.open;
    const openOutbox = world.outboxDisk.open;
    const busy = async () => Promise.reject(new Error('EBUSY'));
    world.copyDisk.open = busy;
    world.outboxDisk.open = busy;
    const app = await world.launch();
    expect(app.offline.openFromCopy()).toBe(false);
    expect(app.offline.canCapture()).toBe(false);
    world.copyDisk.open = open;
    world.outboxDisk.open = openOutbox;
    app.offline.opened();
    await pass(5 * SECOND);
    expect(app.offline.canCapture()).toBe(true);
    expect(app.offline.summary()).toMatchObject({ notes: 1, canStore: true });
  });

  it('stays when the user signs in again while the key store is asked', async () => {
    const before = await world.ready();
    world.server.sessions.delete('anna-1');
    await before.offline.syncNow();
    await before.offline.close();
    const { open } = world.copyDisk;
    world.copyDisk.open = async () => Promise.reject(new Error('EBUSY'));
    const app = await world.launch();
    // Now the system asks the user for a password, and that takes a while.
    const { open: answer, opened: answered } = gate();
    world.copyDisk.open = () => answered.then(open);
    sleep(HOUR);
    app.offline.opened();
    await settle();
    world.signIn('anna-2');
    answer();
    await pass(10 * SECOND);
    // The first session had ended for good, but that is no longer the question.
    expect(app.onSignedOut).not.toHaveBeenCalled();
    expect(app.offline.summary().notes).toBe(1);
    expect(app.offline.canShowPages()).toBe(true);
  });

  it('gets a note soon after it was saved online', async () => {
    const app = await world.ready();
    await app.page.type('Oolong');
    app.offline.pageChanged(`/library/t/${THREAD}.data`);
    await pass(2 * SECOND);
    await app.goOffline();
    await app.page.load();
    expect(app.page.text).toBe('Oolong');
  });

  it('gets a change to a collection soon after it was made', async () => {
    const app = await world.ready();
    world.server.collections = 'Recipes, Teas';
    app.offline.pageChanged('/resources/collections.data');
    await pass(MINUTE);
    await app.goOffline();
    const page = await app.request('/library/collections.data');
    expect(await page.text()).toContain('Recipes, Teas');
  });
});

describe('pages passed on to the network', () => {
  it('turns a redirect into one the window can follow', async () => {
    await (await world.ready()).offline.close();
    const app = await world.launch();
    app.offline.openFromCopy();
    world.server.sessions.clear();
    const page = await app.request('/settings', undefined, 'text/html');
    expect([page.status, page.headers.get('location')]).toEqual([
      302,
      `${APP}/login`,
    ]);
    // Notesploy answered, so this was not a lost connection.
    expect(app.offline.status().offline).toBe(false);
  });
});
