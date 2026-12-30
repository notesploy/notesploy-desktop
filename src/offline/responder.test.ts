import { describe, expect, it, vi } from 'vitest';
import { fileKey, LIBRARY_DOCUMENT, noteKey, pageKey } from './copy-keys';
import { createLocalCopy } from './local-copy';
import { createOutbox, type Capture, type NoteEdit } from './outbox';
import {
  CAPTURE_KEPT_MESSAGE,
  createResponder,
  createThreadLookup,
  EDIT_KEPT_MESSAGE,
  FROM_HEADER,
  KEPT_HEADER,
  messageFor,
  OFFLINE_MESSAGE,
  TRIED_HEADER,
  UNCERTAIN_MESSAGE,
  type ResponderMode,
} from './responder';
import { encodeRouteData } from './router-data';
import type { SealedFolder } from './sealed-folder';

const APP = 'https://app.notesploy.com';
const ANNA = 'user-anna';
const BEN = 'user-ben';
const THREAD = 'a1b2c3d4-0000-4000-8000-000000000001';
const NOTE = 'a1b2c3d4-0000-4000-8000-000000000011';
const OTHER_NOTE = 'a1b2c3d4-0000-4000-8000-000000000012';
const OTHER_THREAD = 'a1b2c3d4-0000-4000-8000-000000000002';
const MODES = ['opening', 'offline', 'sending'] as const;

const notePage = (
  notes: { id: string; text: string; revision: number }[],
  id = THREAD,
) =>
  encodeRouteData('routes/library.thread', {
    thread: { id, title: 'Tea', notes },
    fallbackKey: 'x',
  });

/** Reads a body the way React Router does. */
function decode(body: string) {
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
  return read(0) as Record<string, any>;
}

function memoryFolder() {
  const files = new Map<string, Buffer>();
  const folder = {
    // Work that has to wait, so a test can do something meanwhile.
    reading: undefined as Promise<unknown> | undefined,
    full: false,
    async read(name: string) {
      const data = files.get(name) ?? null;
      await folder.reading;
      return data;
    },
    async write(name: string, data: Buffer) {
      if (folder.full) throw new Error('ENOSPC');
      files.set(name, data);
    },
    remove: async (name: string) => void files.delete(name),
    names: async () => [...files.keys()],
    destroy: async () => files.clear(),
  };
  return folder satisfies SealedFolder;
}

async function setup(mode: ResponderMode = 'offline') {
  const folder = memoryFolder();
  const outboxFolder = memoryFolder();
  const copy = createLocalCopy({
    origin: APP,
    openFolder: async () => folder,
    deleteFolder: folder.destroy,
  });
  const outbox = createOutbox({
    openFolder: async () => outboxFolder,
    hash: (text) => `hash of ${text}`,
    now: () => 1_000,
    onChange: () => {},
  });
  await copy.open();
  await outbox.open();
  await copy.setOwner({
    id: ANNA,
    cookieHash: 'c',
    sessionExpiresAt: 1,
    confirmedAt: 1,
  });
  const state = {
    mode,
    account: ANNA as string | undefined,
    mayStillBeOnline: false,
    isNetworkUp: false,
    unreachable: new Promise<void>(() => {}),
  };
  const network = vi.fn(
    async (_request: Request) => new Response('from the network'),
  );
  const openAfterLibrary = vi.fn();
  const signOut = vi.fn(async () => {
    state.account = undefined;
  });
  const refused = vi.fn();
  const respond = createResponder({
    appOrigin: APP,
    copy,
    outbox,
    mode: () => state.mode,
    reader: () => state.account,
    author: () => state.account,
    network,
    mayStillBeOnline: () => state.mayStillBeOnline,
    isNetworkUp: () => state.isNetworkUp,
    unreachable: () => state.unreachable,
    openAfterLibrary,
    libraryServed: () => {},
    isAppPage: (path) => /^\/(library|settings|threads)/.test(path),
    signOut,
    noteKept: () => {},
    refused,
    threadOf: createThreadLookup({
      copy,
      outbox,
      reader: () => state.account,
    }),
    hash: (text) => `hash of ${text}`,
  });

  const store = (key: string, body: string, type = 'text/x-script') =>
    copy.write(key, { type, body: Buffer.from(body) });
  const request = (path: string, init?: RequestInit, initiator?: string) => {
    const made = new Request(new URL(path, APP), init);
    return initiator === undefined
      ? made
      : Object.assign(made, { initiatorOrigin: initiator });
  };
  const get = (path: string, accept = '*/*', headers = {}) =>
    respond(request(path, { headers: { accept, ...headers } }));
  const openPage = (path: string) => get(path, 'text/html,*/*;q=0.8');
  const submit = (
    path: string,
    fields: Record<string, string>,
    headers: Record<string, string> = {},
  ) =>
    respond(
      request(path, {
        method: 'POST',
        headers,
        body: new URLSearchParams(fields),
      }),
    );
  const saveNote = (
    text: string,
    fields: Record<string, string> = {},
    headers: Record<string, string> = {},
  ) =>
    submit(
      `/library/t/${THREAD}.data`,
      {
        intent: 'note',
        noteId: NOTE,
        expectedRevision: '3',
        text,
        ...fields,
      },
      headers,
    );
  /** Every note as the page reads it. */
  const notes = async (
    path = `/library/t/${THREAD}.data`,
  ): Promise<{ text: string; revision: number }[]> => {
    const page = decode(await (await get(path)).text());
    const [route] = Object.values(page);
    return route.data.thread.notes;
  };
  const shown = async (path?: string) =>
    (await notes(path)).map(({ text }) => text);
  const noNetwork = () => {
    network.mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });
  };
  return {
    copy,
    outbox,
    folder,
    outboxFolder,
    state,
    network,
    noNetwork,
    openAfterLibrary,
    signOut,
    refused,
    respond,
    store,
    notes,
    request,
    get,
    openPage,
    submit,
    saveNote,
    shown,
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const storeNote = (app: Setup, text = 'Green tea') =>
  app.store(
    noteKey(THREAD),
    notePage([
      { id: NOTE, text, revision: 3 },
      { id: OTHER_NOTE, text: 'Black tea', revision: 1 },
    ]),
  );

const isNetworkError = (response: Response) => response.type === 'error';

describe('the words for a missing connection', () => {
  it('do not blame the network when there is one', async () => {
    const app = await setup();
    const messageOf = async (response: Response) =>
      decode(await response.text()).data.error as string;
    const pin = () => app.submit('/library.data', { intent: 'pin' });
    expect(await messageOf(await pin())).toBe(OFFLINE_MESSAGE);
    app.state.isNetworkUp = true;
    expect(await messageOf(await pin())).toMatch(/^Can’t reach Notesploy/);
    expect(await messageOf(await app.saveNote('Oolong'))).toMatch(
      /^Can’t reach Notesploy.*Your change is kept/,
    );
    const { error } = await (await app.get('/api/usage')).json();
    expect(error).toMatchObject({
      code: 'OFFLINE',
      message: messageFor(OFFLINE_MESSAGE, true),
    });
  });

  it('exist for each of them', () => {
    for (const message of [
      OFFLINE_MESSAGE,
      EDIT_KEPT_MESSAGE,
      CAPTURE_KEPT_MESSAGE,
    ]) {
      expect(messageFor(message, false)).toBe(message);
      expect(messageFor(message)).toBe(message);
      expect(messageFor(message, true)).toMatch(
        /^Can’t reach Notesploy|when Notesploy can be reached/,
      );
      expect(messageFor(message, true)).not.toContain('online');
    }
    // This one says only what is known.
    expect(messageFor(UNCERTAIN_MESSAGE, true)).toBe(UNCERTAIN_MESSAGE);
  });
});

describe('a note for a page that has waited long enough', () => {
  const NOTE_ADDRESS = `${APP}/library/t/${THREAD}.data`;

  it('is the stored one with the user’s own edits, also while online', async () => {
    const app = await setup();
    await storeNote(app);
    await app.saveNote('Oolong');
    app.state.mode = 'sending';
    const page = await app.respond.storedNote(
      new URL(`${NOTE_ADDRESS}?_routes=routes%2Flibrary.thread`),
    );
    const { thread } = decode(page!)['routes/library.thread'].data;
    expect(thread.notes[0].text).toBe('Oolong');
    expect(app.network).not.toHaveBeenCalled();
  });

  it('is nothing for other addresses, unknown notes and other people', async () => {
    const app = await setup();
    const read = (address: string) =>
      app.respond.storedNote(new URL(address, APP));
    expect(await read(NOTE_ADDRESS)).toBeUndefined();
    await storeNote(app);
    await app.store(pageKey('/library'), encodeRouteData('routes/library', {}));
    expect(await read('/library.data')).toBeUndefined();
    expect(await read(`/library/t/${THREAD}`)).toBeUndefined();
    expect(
      await read(`${NOTE_ADDRESS}?_routes=routes%2Flibrary`),
    ).toBeUndefined();
    app.state.account = undefined;
    expect(await read(NOTE_ADDRESS)).toBeUndefined();
  });
});

describe('reading offline', () => {
  it('opens the Library from the copy, with the page’s own security headers', async () => {
    const app = await setup();
    await app.copy.write(LIBRARY_DOCUMENT, {
      type: 'text/html; charset=utf-8',
      body: Buffer.from('<html>Library é</html>'),
      headers: { 'content-security-policy': "frame-ancestors 'none'" },
    });
    const page = await app.openPage('/library');
    expect(page.status).toBe(200);
    expect(await page.text()).toBe('<html>Library é</html>');
    expect(page.headers.get('content-security-policy')).toBe(
      "frame-ancestors 'none'",
    );
    // Chromium must not keep a second, unencrypted copy.
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(app.network).not.toHaveBeenCalled();
  });

  it('opens other pages inside the Library', async () => {
    const app = await setup();
    await app.store(LIBRARY_DOCUMENT, '<html></html>', 'text/html');
    for (const path of ['/', '/dashboard']) {
      const page = await app.openPage(path);
      expect([page.status, page.headers.get('location')]).toEqual([
        302,
        '/library',
      ]);
    }
    expect(app.openAfterLibrary).not.toHaveBeenCalled();

    const page = await app.openPage(`/threads/${THREAD}?q=oat%20milk`);
    expect(page.headers.get('location')).toBe('/library');
    expect(app.openAfterLibrary).toHaveBeenCalledWith(
      `/threads/${THREAD}?q=oat%20milk`,
    );
  });

  it('tries the network for a page that is not part of the copy', async () => {
    const app = await setup();
    await app.store(LIBRARY_DOCUMENT, '<html></html>', 'text/html');
    expect(await (await app.openPage('/login')).text()).toBe(
      'from the network',
    );
    app.noNetwork();
    expect(isNetworkError(await app.openPage('/login'))).toBe(true);
  });

  it.each([
    ['/library.data?_routes=routes%2Flibrary', 'grid'],
    ['/library.data?index=&_warm=1&_routes=routes%2Flibrary', 'grid'],
    [`/library/t/${THREAD}.data?q=tea&_routes=routes%2Flibrary`, 'grid'],
    ['/library.data?_routes=routes%2Flibrary&append=1&cursor=c2', 'more'],
    ['/settings.data?section=plan&_routes=routes%2Fsettings', 'settings'],
  ])('finds the stored data for %s', async (path, expected) => {
    const app = await setup();
    await app.store(pageKey('/library'), 'grid');
    await app.store(pageKey('/library?cursor=c2'), 'more');
    await app.store(pageKey('/settings'), 'settings');
    const response = await app.get(path);
    expect(await response.text()).toBe(expected);
    expect(response.headers.get('x-remix-response')).toBe('yes');
  });

  it('shows one stored note both over the Library and on its own page', async () => {
    const app = await setup();
    await storeNote(app);
    const overlay = await app.get(
      `/library/t/${THREAD}.data?_routes=routes%2Flibrary.thread`,
    );
    const page = await app.get(
      `/threads/${THREAD}.data?_routes=routes%2Fthread`,
    );
    const overlayData = decode(await overlay.text());
    const pageData = decode(await page.text());
    expect(Object.keys(overlayData)).toEqual(['routes/library.thread']);
    expect(Object.keys(pageData)).toEqual(['routes/thread']);
    expect(pageData['routes/thread']).toEqual(
      overlayData['routes/library.thread'],
    );
  });

  // One failed answer to any of these replaces the page on screen with an error.
  it.each([
    ['/resources/continue.data', 'routes/resources.continue'],
    ['/resources/thread-stats.data', 'routes/resources.thread-stats'],
    [
      `/resources/collections.data?threadId=${THREAD}`,
      'routes/resources.collections',
    ],
    ['/library/spaces.data?picker=1', 'routes/spaces'],
    ['/library.data?cursor=unknown&append=1', 'routes/library'],
    [
      `/library/collections/${THREAD}.data?cursor=unknown&append=1`,
      'routes/collection',
    ],
  ])('always has an answer for %s', async (path, route) => {
    const app = await setup();
    const url = `${path}${path.includes('?') ? '&' : '?'}_routes=${encodeURIComponent(route)}`;
    const response = await app.get(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('x-remix-response')).toBe('yes');
    expect(decode(await response.text())).toHaveProperty([route, 'data']);
  });

  it('ends the list of notes with the Library’s own "could not load more"', async () => {
    const app = await setup();
    const response = await app.get('/library.data?cursor=unknown&append=1');
    const { data } = decode(await response.text())['routes/library'];
    expect(data).toMatchObject({
      library: { items: [], nextCursor: null },
      nextPage: null,
      appendError: true,
    });
  });

  it('answers every question about routes with the stored build', async () => {
    const app = await setup();
    const paths = '/__manifest?paths=%2Flibrary%2C%2Fguides&version=abc';
    // Without a build, and for nobody: still a valid answer.
    expect(await (await app.get(paths)).json()).toEqual({});
    const routes = { root: { id: 'root' }, 'routes/guides': { id: 'g' } };
    await app.store(
      fileKey('/assets/manifest-abc.js'),
      `window.__reactRouterManifest=${JSON.stringify({ routes, version: 'abc' })};`,
      'text/javascript',
    );
    app.copy.setBuild({ version: 'abc', files: [] });
    const response = await app.get(paths);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(routes);

    await app.store(fileKey('/assets/manifest-abc.js'), 'not a manifest');
    expect(await (await app.get(paths)).json()).toEqual({});
  });

  it('serves stored API answers and images, an old preview included', async () => {
    const app = await setup();
    const preview = `/api/threads/${THREAD}/preview`;
    await app.store(fileKey(`${preview}?v=1`), 'png', 'image/png');
    await app.store(fileKey('/api/usage'), '{"used":1}', 'application/json');
    const image = await app.get(`${preview}?v=2`);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(await image.text()).toBe('png');
    expect(await (await app.get('/api/usage')).json()).toEqual({ used: 1 });
  });

  it('never says "signed out", which would send the page to the sign-in form', async () => {
    const app = await setup();
    const everything = [
      '/library.data',
      '/bookmarks.data',
      '/__manifest',
      '/api/usage',
      `/api/threads/${THREAD}/references`,
      `/resources/sidebar?owner=${ANNA}`,
      '/assets/a.js',
      '/library',
    ];
    for (const account of [ANNA, undefined]) {
      app.state.account = account;
      for (const path of everything) {
        for (const accept of ['*/*', 'text/html']) {
          const { status, headers } = await app.get(path, accept);
          expect([200, 503, 0]).toContain(status);
          expect(headers.has('x-remix-redirect')).toBe(false);
        }
      }
    }
    const missing = await app.get('/api/usage');
    expect(missing.status).toBe(503);
    expect(await missing.json()).toMatchObject({ error: { code: 'OFFLINE' } });
  });

  it('asks the network for something missing only while that may work', async () => {
    const app = await setup();
    app.state.mayStillBeOnline = true;
    expect(await (await app.get('/bookmarks.data')).text()).toBe(
      'from the network',
    );
    app.noNetwork();
    expect(isNetworkError(await app.get('/bookmarks.data'))).toBe(true);
    expect((await app.get('/api/usage')).status).toBe(503);
    expect((await app.get('/resources/continue.data')).status).toBe(200);

    app.network.mockClear();
    app.state.mayStillBeOnline = false;
    await app.get('/bookmarks.data');
    expect(app.network).not.toHaveBeenCalled();
  });
});

describe('opening the app', () => {
  it('shows pages and app files from the copy', async () => {
    const app = await setup('opening');
    await app.store(LIBRARY_DOCUMENT, 'document', 'text/html');
    await app.store(pageKey('/library'), 'grid');
    await app.store(fileKey('/assets/a.js'), 'script', 'text/javascript');
    expect(await (await app.openPage('/library')).text()).toBe('document');
    expect(await (await app.get('/library.data')).text()).toBe('grid');
    expect(await (await app.get('/assets/a.js')).text()).toBe('script');
    expect(app.network).not.toHaveBeenCalled();
  });

  it('asks the server for API answers and for whatever is not stored', async () => {
    const app = await setup('opening');
    await app.store(fileKey('/api/usage'), 'old', 'application/json');
    for (const path of ['/api/usage', '/bookmarks.data', '/brand/logo.svg']) {
      expect(await (await app.get(path)).text()).toBe('from the network');
    }
  });

  // On a network that does not answer, an image would never be asked for again.
  it('shows the pictures of the copy, but only the very same ones', async () => {
    const app = await setup('opening');
    const preview = `/api/threads/${THREAD}/preview`;
    await app.copy.write(
      fileKey(`${preview}?v=2`),
      { type: 'image/png', body: Buffer.from('png') },
      `${preview}?v=2`,
    );
    expect(await (await app.get(`${preview}?v=2`)).text()).toBe('png');
    expect(app.network).not.toHaveBeenCalled();
    expect(await (await app.get(`${preview}?v=3`)).text()).toBe(
      'from the network',
    );
  });

  it('goes on from the copy when the network fails after all', async () => {
    const app = await setup('opening');
    app.noNetwork();
    await app.store(fileKey('/api/usage'), 'old', 'application/json');
    expect(await (await app.get('/api/usage')).text()).toBe('old');
    expect((await app.get('/resources/continue.data')).status).toBe(200);
    expect((await app.get('/api/categories')).status).toBe(503);
  });
});

describe('while changes are being sent', () => {
  it('lays edits the server does not have yet over its page', async () => {
    const app = await setup('sending');
    await storeNote(app, 'Stored long ago');
    await app.saveNote('Oolong');
    app.network.mockImplementation(
      async () =>
        new Response(
          notePage([
            { id: NOTE, text: 'Green tea', revision: 3 },
            { id: OTHER_NOTE, text: 'New from the server', revision: 2 },
          ]),
        ),
    );
    expect(await app.shown()).toEqual(['Oolong', 'New from the server']);
  });

  it('passes on a redirect as it is', async () => {
    const app = await setup('sending');
    await storeNote(app);
    await app.saveNote('Oolong');
    const redirect = new Response('to /login', { status: 202 });
    app.network.mockResolvedValue(redirect);
    expect(await app.get(`/library/t/${THREAD}.data`)).toBe(redirect);
  });

  it('answers from the copy when the connection drops again', async () => {
    const app = await setup('sending');
    await storeNote(app);
    await app.saveNote('Oolong');
    app.noNetwork();
    expect(await app.shown()).toEqual(['Oolong', 'Black tea']);
  });

  it.each(['opening', 'sending'] as const)(
    'sends everything but note edits straight on while %s',
    async (mode) => {
      const app = await setup(mode);
      const capture = {
        intent: 'capture',
        idempotencyKey: 'k',
        sourceUrl: 'https://example.com/tea',
      };
      for (const fields of [capture, { intent: 'signout' }]) {
        await app.submit('/library.data', fields);
        const passed = app.network.mock.lastCall?.[0];
        // The form has been looked at, but it must still arrive.
        expect(await passed?.text()).toBe(
          new URLSearchParams(fields as Record<string, string>).toString(),
        );
      }
      expect(app.outbox.items(ANNA)).toEqual([]);
      expect(app.signOut).not.toHaveBeenCalled();

      app.network.mockClear();
      await storeNote(app);
      await app.saveNote('Oolong');
      expect(app.network).not.toHaveBeenCalled();
      expect(app.outbox.items(ANNA)).toHaveLength(1);
    },
  );
});

describe('a form that was sent once without an answer', () => {
  const tried = { [TRIED_HEADER]: '' };

  it.each(['opening', 'sending', 'offline'] as const)(
    'is not sent again when that could do it twice, %s',
    async (mode) => {
      const app = await setup(mode);
      const response = await app.submit(
        '/library.data',
        { intent: 'create-collection' },
        tried,
      );
      expect(response.status).toBe(503);
      expect(decode(await response.text())).toEqual({
        data: { error: UNCERTAIN_MESSAGE },
      });
      expect(app.network).not.toHaveBeenCalled();
    },
  );

  it.each(['capture', 'signout'])('is sent again for a %s', async (intent) => {
    const app = await setup('sending');
    await app.submit('/library.data', { intent }, tried);
    expect(app.network).toHaveBeenCalledTimes(1);
  });
});

describe('who may ask', () => {
  it.each(MODES)(
    'lets other sites open a page, but nothing else, while %s',
    async (mode) => {
      const app = await setup(mode);
      await app.store(LIBRARY_DOCUMENT, 'secret', 'text/html');
      await storeNote(app);
      const edit = {
        method: 'POST',
        body: new URLSearchParams({
          intent: 'note',
          noteId: NOTE,
          expectedRevision: '3',
          text: 'Not mine',
        }),
      };
      const note = `/library/t/${THREAD}.data`;
      const html = { headers: { accept: 'text/html' } };
      const refused = [
        app.request(note, {}, 'https://evil.example'),
        // A sandboxed frame.
        app.request(note, {}, 'null'),
        app.request(note, edit, 'https://evil.example'),
        app.request('/library', { method: 'POST', ...html }, 'null'),
      ];
      for (const request of refused) {
        expect(isNetworkError(await app.respond(request))).toBe(true);
      }
      expect(app.network).not.toHaveBeenCalled();

      const requests = [
        app.request('/library', html, 'https://evil.example'),
        app.request('https://images.example/a.png'),
        app.request(`https://app.notesploy.com.evil.example${note}`),
        app.request(`http://app.notesploy.com${note}`),
      ];
      for (const request of requests) {
        const response = await app.respond(request);
        expect(await response.text()).toBe('from the network');
      }
      expect(app.network).toHaveBeenCalledTimes(requests.length);
      expect(app.outbox.items(ANNA)).toEqual([]);
    },
  );

  it('serves the page itself, and navigations that nobody started', async () => {
    const app = await setup();
    await app.store(LIBRARY_DOCUMENT, 'document', 'text/html');
    const html = { headers: { accept: 'text/html' } };
    for (const initiator of [undefined, APP]) {
      const page = await app.respond(app.request('/library', html, initiator));
      expect(await page.text()).toBe('document');
    }
  });

  it.each(MODES)('shows nothing while nobody is known, %s', async (mode) => {
    const app = await setup(mode);
    app.noNetwork();
    await app.store(LIBRARY_DOCUMENT, 'secret', 'text/html');
    await app.store(pageKey('/library'), 'secret');
    await app.store(fileKey('/api/usage'), 'secret', 'application/json');
    await storeNote(app, 'secret');
    app.state.account = undefined;
    for (const path of [
      '/library',
      '/library.data',
      '/api/usage',
      `/library/t/${THREAD}.data`,
      `/library/t/${THREAD}.data?_routes=routes%2Flibrary`,
      '/__manifest',
      '/resources/continue.data',
    ]) {
      for (const accept of ['*/*', 'text/html']) {
        const response = await app.get(path, accept);
        expect(await response.text()).not.toContain('secret');
      }
    }
    expect(app.openAfterLibrary).not.toHaveBeenCalled();
  });

  // Reads one path, but lets `meanwhile` happen before the file arrives from the disk.
  async function whileReading(
    path: string,
    accept: string,
    meanwhile: (app: Setup) => void,
  ) {
    const app = await setup();
    await app.store(LIBRARY_DOCUMENT, 'secret', 'text/html');
    await app.store(pageKey('/library'), 'secret');
    await app.store(fileKey('/api/usage'), 'secret', 'application/json');
    await storeNote(app, 'secret');
    let arrive = () => {};
    app.folder.reading = new Promise<void>((resolve) => (arrive = resolve));
    const response = app.get(path, accept);
    meanwhile(app);
    arrive();
    return (await response).text();
  }

  it.each([
    ['the Library', '/library', 'text/html'],
    ['a note', `/library/t/${THREAD}.data`, '*/*'],
    ['an API answer', '/api/usage', '*/*'],
  ])('holds back %s when the account signs out', async (_, path, accept) => {
    const body = await whileReading(path, accept, (app) => {
      app.state.account = undefined;
    });
    expect(body).not.toContain('secret');
  });

  it('holds back page data when the account signs out', async () => {
    const body = await whileReading('/library.data', '*/*', (app) => {
      app.state.account = undefined;
    });
    expect(body).not.toContain('secret');
  });

  it.each([
    ['the Library', '/library', 'text/html'],
    ['page data', '/library.data', '*/*'],
    ['a note', `/library/t/${THREAD}.data`, '*/*'],
  ])('holds back %s when another account signs in', async (_, path, accept) => {
    const body = await whileReading(path, accept, (app) => {
      app.state.account = BEN;
    });
    expect(body).not.toContain('secret');
  });
});

describe('note edits', () => {
  it.each(MODES)(
    'are kept and shown again after a reload, %s',
    async (mode) => {
      const app = await setup(mode);
      app.noNetwork();
      await storeNote(app);
      const response = await app.saveNote('Oolong & "milk"\n\n- ünï 🍵');
      expect(response.status).toBe(200);
      // The bridge must not report this as saved on the server.
      expect(response.headers.has(KEPT_HEADER)).toBe(true);
      // The revision stays: the server has not made a new one.
      expect(decode(await response.text())).toEqual({
        data: { ok: true, note: { id: NOTE, revision: 3 } },
      });
      for (const path of [
        `/library/t/${THREAD}.data?_routes=routes%2Flibrary.thread`,
        `/threads/${THREAD}.data?_routes=routes%2Fthread&q=tea`,
      ]) {
        expect(await app.shown(path)).toEqual([
          'Oolong & "milk"\n\n- ünï 🍵',
          'Black tea',
        ]);
      }
      expect(app.outbox.items(ANNA)).toMatchObject([
        {
          kind: 'note',
          owner: ANNA,
          threadId: THREAD,
          noteId: NOTE,
          baseRevision: 3,
          state: 'waiting',
        },
      ]);
    },
  );

  it('keeps both texts when a second window changes the note it had open before', async () => {
    const app = await setup('offline');
    await storeNote(app);
    const from = { [FROM_HEADER]: 'hash of Green tea' };
    await app.saveNote('Oolong', {}, from);
    await app.saveNote('Rooibos', {}, from);
    expect(app.outbox.items(ANNA)).toMatchObject([
      { state: 'waiting', text: 'Oolong' },
      { state: 'conflict', text: 'Rooibos', otherText: 'Oolong' },
    ]);
  });

  it('show the newest text of each note', async () => {
    const app = await setup();
    await storeNote(app);
    await app.saveNote('Oolong');
    await app.saveNote('Rooibos', {
      noteId: OTHER_NOTE,
      expectedRevision: '1',
    });
    await app.saveNote('');
    expect(await app.shown()).toEqual(['', 'Rooibos']);
    expect(app.outbox.items(ANNA)).toHaveLength(2);
  });

  it.each([
    ['is not stored', undefined],
    ['has another form', 'not page data'],
    [
      'does not have the note',
      notePage([{ id: OTHER_NOTE, text: 'Black tea', revision: 1 }]),
    ],
  ])(
    'are kept, but not called saved, when the page %s',
    async (_, page: string | undefined) => {
      const app = await setup();
      if (page !== undefined) await app.store(noteKey(THREAD), page);
      const response = await app.saveNote('Oolong');
      expect(response.status).toBe(503);
      expect(response.headers.get('x-remix-response')).toBe('yes');
      expect(decode(await response.text())).toEqual({
        data: { error: EDIT_KEPT_MESSAGE },
      });
      expect(app.outbox.items(ANNA)).toMatchObject([{ text: 'Oolong' }]);
    },
  );

  it('are not called saved or kept when the disk is full', async () => {
    const app = await setup();
    await storeNote(app);
    app.outboxFolder.full = true;
    const response = await app.saveNote('Oolong');
    expect(response.status).toBe(503);
    expect(decode(await response.text())).toEqual({
      data: { error: OFFLINE_MESSAGE },
    });
    expect(await app.shown()).toEqual(['Green tea', 'Black tea']);
    // The page tries again, and by then there is room.
    app.outboxFolder.full = false;
    expect((await app.saveNote('Oolong')).status).toBe(200);
    expect(await app.shown()).toEqual(['Oolong', 'Black tea']);
  });

  it('are not taken while it is not certain whose they are', async () => {
    const app = await setup();
    await storeNote(app);
    app.state.account = undefined;
    const response = await app.saveNote('Oolong');
    // An error the editor shows next to the text, which stays on screen.
    expect(response.status).toBe(503);
    expect(response.headers.get('x-remix-response')).toBe('yes');
    expect(app.outbox.items(ANNA)).toEqual([]);
  });

  it.each([
    ['no note', { noteId: '' }],
    ['no revision', { expectedRevision: '' }],
    ['revision 0', { expectedRevision: '0' }],
    ['half a revision', { expectedRevision: '1.5' }],
    ['a word for a revision', { expectedRevision: 'three' }],
    ['more than a note can hold', { text: 'x'.repeat(50_001) }],
  ])('are refused with %s', async (_, fields: Record<string, string>) => {
    const app = await setup();
    await storeNote(app);
    const response = await app.saveNote('Oolong', fields);
    expect(response.status).toBe(503);
    expect(decode(await response.text()).data).not.toHaveProperty('ok');
    expect(app.outbox.items(ANNA)).toEqual([]);
  });

  // Leaving a note saves its last text to the page that opens next.
  it('find their note when they are posted to another page', async () => {
    const app = await setup();
    await storeNote(app);
    await app.store(
      noteKey(OTHER_THREAD),
      notePage([{ id: 'other', text: 'Coffee', revision: 1 }], OTHER_THREAD),
    );
    app.copy.rememberOpened(THREAD);
    app.copy.rememberOpened(OTHER_THREAD);
    const response = await app.submit('/library.data', {
      intent: 'note',
      noteId: NOTE,
      expectedRevision: '3',
      text: 'Last words',
    });
    expect(response.status).toBe(200);
    expect(await app.shown()).toEqual(['Last words', 'Black tea']);
  });

  it('find their note when it is not stored but was edited before', async () => {
    const app = await setup();
    app.copy.rememberOpened(THREAD);
    await app.saveNote('First words');
    await app.submit('/library.data', {
      intent: 'note',
      noteId: NOTE,
      expectedRevision: '3',
      text: 'First words and last words',
    });
    const [edit] = app.outbox.items(ANNA) as NoteEdit[];
    expect(edit.text).toBe('First words and last words');
  });

  // The page reads the note from the server next, with the edit put into it.
  it.each(['opening', 'sending'] as const)(
    'are called saved without a stored page while %s',
    async (mode) => {
      const app = await setup(mode);
      expect((await app.saveNote('Oolong')).status).toBe(200);
      expect(app.outbox.items(ANNA)).toMatchObject([{ text: 'Oolong' }]);
    },
  );

  it('never take the text of an edit that waits for a decision', async () => {
    const app = await setup();
    await storeNote(app);
    await app.saveNote('Mine');
    const [mine] = app.outbox.items(ANNA);
    await app.outbox.setAside(mine.id, 'conflict', 'Changed', 'Theirs');
    // The page shows the other version now, not the one that is on hold.
    expect(await app.shown()).toEqual(['Green tea', 'Black tea']);
    await app.saveNote('Newer');
    expect(await app.shown()).toEqual(['Newer', 'Black tea']);
    expect(app.outbox.items(ANNA)).toMatchObject([
      { state: 'conflict', text: 'Mine', otherText: 'Theirs' },
      { state: 'waiting', text: 'Newer' },
    ]);
  });

  it('are only shown to the account that made them', async () => {
    const app = await setup();
    await storeNote(app);
    await app.outbox.putNote({
      owner: BEN,
      threadId: THREAD,
      noteId: NOTE,
      baseRevision: 3,
      text: 'By Ben',
      attempted: [],
    });
    expect(await app.shown()).toEqual(['Green tea', 'Black tea']);
  });
});

describe('captures made offline', () => {
  const link = {
    intent: 'capture',
    idempotencyKey: 'key-1',
    sourceUrl: ' https://example.com/tea ',
  };
  const collectionId = 'a1b2c3d4-0000-4000-8000-0000000000c1';

  it.each([
    [
      'a link',
      { ...link, kind: 'link', pastedText: '', spaceId: 'space-1' },
      {
        mode: 'note',
        body: { sourceUrl: 'https://example.com/tea' },
        spaceId: 'space-1',
      },
    ],
    [
      'only the link',
      { ...link, saveForLater: 'yes', pastedText: 'x', collectionId },
      {
        mode: 'bookmark',
        // The API refuses a bookmark with any field it does not know.
        body: { sourceUrl: 'https://example.com/tea', collectionId },
      },
    ],
    [
      'a highlight',
      {
        intent: 'capture',
        idempotencyKey: 'key-1',
        kind: 'highlight',
        pastedText: 'Tea is a drink made from leaves.',
        sourceUrl: '',
        title: 'Tea',
        collectionId,
      },
      {
        mode: 'note',
        body: {
          kind: 'highlight',
          pastedText: 'Tea is a drink made from leaves.',
          title: 'Tea',
        },
      },
    ],
  ])(
    'keeps %s as the API expects it',
    async (_, fields: Record<string, string>, expected) => {
      const app = await setup();
      const response = await app.submit('/library.data', fields);
      // An error answer keeps the form open. "Saved" would send the page to a note that is not there.
      expect(response.status).toBe(503);
      expect(decode(await response.text()).data).toMatchObject({
        kept: true,
        message: CAPTURE_KEPT_MESSAGE,
        error: CAPTURE_KEPT_MESSAGE,
        captureKey: 'key-1',
      });
      expect(app.outbox.items(ANNA)).toMatchObject([
        { id: 'key-1', owner: ANNA, state: 'waiting', ...expected },
      ]);
      const [item] = app.outbox.items(ANNA) as Capture[];
      expect(item.body).toEqual(expected.body);
    },
  );

  it('keeps one capture however often Save is pressed', async () => {
    const app = await setup();
    await Promise.all([
      app.submit('/library.data', link),
      app.submit('/library.data', link),
    ]);
    await app.submit('/share.data', link);
    expect(app.outbox.items(ANNA)).toHaveLength(1);
  });

  it.each([
    ['no key', { ...link, idempotencyKey: '' }],
    ['a key the API refuses', { ...link, idempotencyKey: 'a key' }],
    ['a key that is too long', { ...link, idempotencyKey: 'k'.repeat(201) }],
    ['no link', { ...link, sourceUrl: '  ' }],
    ['no text', { ...link, kind: 'highlight', pastedText: ' \n' }],
  ])('does not claim to keep one with %s', async (_, fields) => {
    const app = await setup();
    const response = await app.submit('/library.data', fields);
    expect(response.status).toBe(503);
    expect(decode(await response.text())).toEqual({
      data: { error: OFFLINE_MESSAGE },
    });
    expect(app.outbox.items(ANNA)).toEqual([]);
  });

  it('does not claim to keep one when the disk is full', async () => {
    const app = await setup();
    app.outboxFolder.full = true;
    const response = await app.submit('/library.data', link);
    expect(decode(await response.text())).toEqual({
      data: { error: OFFLINE_MESSAGE },
    });
  });

  it('repeats the request the page already made', async () => {
    const app = await setup();
    const pastedText = 'Copied from the page.\n';
    await app.submit('/library.data', { ...link, pastedText });
    const [item] = app.outbox.items(ANNA) as Capture[];
    expect(item.body.pastedText).toBe(pastedText);
  });
});

describe('other changes made offline', () => {
  it('signs out on this computer and leaves for the sign-in page', async () => {
    const app = await setup();
    const response = await app.submit('/library.data', { intent: 'signout' });
    expect(app.signOut).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(204);
    expect(response.headers.get('x-remix-redirect')).toBe('/login');
    expect(response.headers.get('x-remix-reload-document')).toBe('true');
  });

  // A failed request, or an answer without the header, would replace the page with an error.
  it('fails in a way the page can show next to the button', async () => {
    const app = await setup();
    const forms = [
      new URLSearchParams({ intent: 'pin', pinned: 'true' }),
      new URLSearchParams({ intent: 'add', threadId: THREAD }),
      new URLSearchParams('intent=__proto__&intent=note'),
      new URLSearchParams(),
      new FormData(),
      'not a form',
    ];
    for (const body of forms) {
      const response = await app.respond(
        app.request(`/threads/${THREAD}.data`, { method: 'POST', body }),
      );
      expect(response.status).toBe(503);
      expect(response.headers.get('x-remix-response')).toBe('yes');
      expect(decode(await response.text())).toEqual({
        data: { error: OFFLINE_MESSAGE },
      });
    }
    expect(app.refused).not.toHaveBeenCalled();
    const api = await app.respond(
      app.request('/api/flashcards/cards/1/reviews', {
        method: 'POST',
        body: '{}',
      }),
    );
    expect(api.status).toBe(503);
    // A whole page that posts a form would be replaced by any answer with content.
    const page = await app.respond(
      app.request('/settings?section=plan', {
        method: 'POST',
        headers: { accept: 'text/html' },
        body: new URLSearchParams({ intent: 'subscribe' }),
      }),
    );
    expect(page.status).toBe(204);
    expect(app.refused).toHaveBeenCalledTimes(1);
    expect(app.network).not.toHaveBeenCalled();
    expect(app.outbox.items(ANNA)).toEqual([]);
  });
});
