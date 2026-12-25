import { describe, expect, it, vi } from 'vitest';
import { fileKey, LIBRARY_DOCUMENT, noteKey, pageKey } from './copy-keys';
import { createLocalCopy } from './local-copy';
import { encodeRouteData } from './router-data';
import type { SealedFolder } from './sealed-folder';
import { createSync, NOTES_KEPT, referencedFiles, type Download } from './sync';

const ANNA = { id: 'user-anna', cookies: 'session=anna' };
const HOUR = 60 * 60_000;
const uuid = (number: number) =>
  `a1b2c3d4-0000-4000-8000-${String(number).padStart(12, '0')}`;

type Answer = Partial<Omit<Download, 'body'>> & { body?: string };

/** Notesploy as the sync sees it. `answers` replaces single answers; it may also throw. */
function fakeServer() {
  const server = {
    version: 'v1',
    owner: ANNA.id,
    /** The user's own words, as the Library carries them in its data. */
    words: '',
    frame: 'sidebar 1',
    notes: [1, 2, 3].map((number) => ({
      id: uuid(number),
      revision: 1,
      updatedAt: '2026-12-01T10:00:00.000Z',
      status: 'ready',
      preview: { url: `/api/threads/${uuid(number)}/preview?v=1` },
    })),
    collections: [{ id: uuid(900) }],
    answers: new Map<string, () => Answer>(),
    requests: [] as string[],
    /** Called with each path before it is answered. */
    onRequest: async (_path: string): Promise<void> => {},
    fail(path: string, status = 503) {
      server.answers.set(path, () => ({ status, body: '<h1>Error</h1>' }));
    },
    drop(path: string) {
      server.answers.set(path, () => {
        throw new TypeError('Failed to fetch');
      });
    },
    async download(path: string, cookies: string): Promise<Download> {
      server.requests.push(path);
      expect(cookies).toBe(ANNA.cookies);
      await server.onRequest(path);
      const answer = (server.answers.get(path) ?? (() => normal(path)))();
      return {
        status: answer.status ?? 200,
        type: answer.type ?? 'application/json',
        headers: answer.headers ?? {},
        body: Buffer.from(answer.body ?? ''),
      };
    },
  };

  function normal(path: string): Answer {
    const { version } = server;
    const { pathname, searchParams } = new URL(path, 'https://x.invalid');
    if (path === '/library') {
      return {
        type: 'text/html',
        body:
          `<html><link href="/assets/app-${version}.css">` +
          `<script src="/assets/manifest-${version}.js"></script>` +
          `<script>{"ownerId":"${server.owner}","text":"${server.words}"}</script></html>`,
        headers: {
          'content-security-policy': "frame-ancestors 'none'",
          'set-cookie': 'private',
        },
      };
    }
    if (path === `/assets/manifest-${version}.js`) {
      return {
        type: 'text/javascript',
        body: `x={"module":"/assets/page-${version}.js","routes":{}}`,
      };
    }
    if (path === `/assets/page-${version}.js`) {
      return {
        type: 'text/javascript',
        body: `import("./chunk-${version}.js");logo="/brand/logo.svg"`,
      };
    }
    if (path === `/assets/chunk-${version}.js`) {
      // Scripts name files that do not exist, and each other in a circle.
      return {
        type: 'text/javascript',
        body: `from"./page-${version}.js";help("./example.config.js")`,
      };
    }
    if (path === `/assets/app-${version}.css`) {
      return { type: 'text/css', body: 'src:url("/assets/font.woff2")' };
    }
    if (path === '/assets/font.woff2') return { type: 'font/woff2' };
    if (path === '/brand/logo.svg') return { type: 'image/svg+xml' };
    if (path === '/api/threads' || pathname === '/api/threads') {
      const start = Number(searchParams.get('cursor') ?? 0);
      const limit = Number(searchParams.get('limit'));
      const end = start + limit;
      return {
        body: JSON.stringify({
          items: server.notes.slice(start, end),
          nextCursor: end < server.notes.length ? String(end) : null,
        }),
      };
    }
    if (path === '/api/collections') {
      return { body: JSON.stringify({ items: server.collections }) };
    }
    const [, thread, part] =
      /^\/api\/threads\/([^/]+)\/(.+)$/.exec(pathname) ?? [];
    if (part === 'references') {
      const crop = `/api/threads/${thread}/crops/${uuid(500)}`;
      return { body: JSON.stringify({ crops: [{ url: crop }] }) };
    }
    if (part) return { type: 'image/png', body: `image ${path}` };
    if (pathname === '/resources/sidebar') {
      return { body: JSON.stringify({ path: '/library/spaces/manual:7' }) };
    }
    if (pathname.startsWith('/api/')) return { body: '{}' };
    if (pathname.endsWith('.data')) {
      const route = searchParams.get('_routes') ?? '';
      const id = /\/library\/t\/(.+)\.data/.exec(pathname)?.[1];
      const note = server.notes.find((candidate) => candidate.id === id);
      if (id && !note) return { status: 404 };
      return {
        type: 'text/x-script',
        body: encodeRouteData(route, {
          path,
          revision: note?.revision ?? null,
          frame: route === 'routes/workspace' ? server.frame : null,
        }),
      };
    }
    return { status: 404, type: 'text/html', body: '<h1>Not found</h1>' };
  }
  return server;
}

function memoryFolder(): SealedFolder {
  const files = new Map<string, Buffer>();
  return {
    read: async (name) => files.get(name) ?? null,
    write: async (name, data) => void files.set(name, data),
    remove: async (name) => void files.delete(name),
    names: async () => [...files.keys()],
    destroy: async () => files.clear(),
  };
}

async function setup() {
  const server = fakeServer();
  const copy = createLocalCopy({
    origin: 'https://app.notesploy.com',
    openFolder: async () => memoryFolder(),
    deleteFolder: async () => {},
  });
  await copy.open();
  const owner = (id: string) => ({
    id,
    cookieHash: id,
    sessionExpiresAt: 1,
    confirmedAt: 1,
  });
  await copy.setOwner(owner(ANNA.id));
  const state = { now: 1_000, mayContinue: true };
  const sync = createSync({
    copy,
    download: server.download,
    hash: (text) => `hash of ${text}`,
    now: () => state.now,
  });
  return {
    server,
    copy,
    state,
    refreshNote: (id: string) => sync.refreshNote(id, ANNA.cookies),
    sync,
    run: ({ inUse = true } = {}) => {
      server.requests.length = 0;
      return sync.run(ANNA, () => state.mayContinue, inUse);
    },
    text: async (key: string) => (await copy.read(key))?.body.toString(),
    changeAccount: async () => {
      await copy.clear();
      await copy.setOwner(owner('user-ben'));
    },
  };
}

const notes = [1, 2, 3].map(uuid);
const crop = (id: string) => fileKey(`/api/threads/${id}/crops/${uuid(500)}`);
const references = (id: string) => fileKey(`/api/threads/${id}/references`);
const preview = (id: string) => fileKey(`/api/threads/${id}/preview`);
const notePath = (id: string) =>
  `/library/t/${id}.data?_routes=routes%2Flibrary.thread`;
const LIST = '/api/threads?limit=50&hideBookmarks=true';
const NEWEST = '/api/threads?limit=50';
const FRAME = '/library.data?_routes=routes%2Fworkspace';

describe('referencedFiles', () => {
  it('finds the files scripts, style sheets and pages name', () => {
    expect(
      referencedFiles(
        `import"./a-1_x.js";["assets/b.css","/assets/c/d.js"];` +
          `url(/brand/e.svg);\`/icons/f.png\`;"/assets/../../secret.js";` +
          `"https://example.com/assets/g.js";"/assets/no-ending"`,
      ).toSorted(),
    ).toEqual([
      '/assets/a-1_x.js',
      '/assets/b.css',
      '/assets/c/d.js',
      '/brand/e.svg',
      '/icons/f.png',
    ]);
  });
});

describe('a first sync', () => {
  it('stores everything the app needs to open and show notes', async () => {
    const { run, copy, state } = await setup();
    expect(await run()).toBe(true);
    const expected = [
      LIBRARY_DOCUMENT,
      pageKey('/library'),
      pageKey('/library/collections'),
      pageKey(`/library/collections/${uuid(900)}`),
      pageKey('/library/spaces/manual:7'),
      pageKey('/library/spaces?picker=1'),
      pageKey('/resources/continue'),
      fileKey(`/resources/sidebar?owner=${ANNA.id}`),
      fileKey('/api/usage'),
      ...['manifest-v1.js', 'page-v1.js', 'chunk-v1.js', 'app-v1.css'].map(
        (name) => fileKey(`/assets/${name}`),
      ),
      fileKey('/assets/font.woff2'),
      fileKey('/brand/logo.svg'),
      ...notes.flatMap((id) => [
        noteKey(id),
        references(id),
        crop(id),
        preview(id),
      ]),
    ];
    expect(expected.filter((key) => !copy.has(key))).toEqual([]);
    expect(copy.build()?.version).toBe('v1');
    expect(copy.summary()).toMatchObject({ notes: 3, syncedAt: state.now });
  });

  it('keeps a page’s security headers but none of its cookies', async () => {
    const { run, copy } = await setup();
    await run();
    expect((await copy.read(LIBRARY_DOCUMENT))?.headers).toEqual({
      'content-security-policy': "frame-ancestors 'none'",
    });
  });

  it('walks the lists to their end, up to the number of notes kept', async () => {
    const { run, server, copy } = await setup();
    const [first] = server.notes;
    server.notes = Array.from({ length: NOTES_KEPT + 30 }, (_, index) => ({
      ...first,
      id: uuid(index + 1),
      preview: { url: 'https://example.com/elsewhere.png' },
    }));
    const next = (cursor: string | null) => () => ({
      body: encodeRouteData('routes/library', {
        nextPage: cursor && `/library?cursor=${cursor}`,
      }),
    });
    const grid = (cursor = '') =>
      `/library.data?${cursor && `cursor=${cursor}&`}_routes=routes%2Flibrary`;
    server.answers.set(grid(), next('c2'));
    server.answers.set(grid('c2'), next('c3'));
    // A page that names itself must not be read for ever.
    server.answers.set(grid('c3'), next('c3'));
    expect(await run()).toBe(true);
    expect(copy.summary().notes).toBe(NOTES_KEPT);
    expect(copy.has(pageKey('/library?cursor=c3'))).toBe(true);
    // The preview from another site was not asked for with the account's cookies.
    expect(server.requests.filter((path) => path.includes('://'))).toEqual([]);
  });

  it('leaves out images that are too large or not images', async () => {
    const { run, server, copy } = await setup();
    const path = (id: string) => `/api/threads/${id}/preview?v=1`;
    server.answers.set(path(notes[0]), () => ({
      type: 'image/png',
      body: 'x'.repeat(8 * 1024 * 1024 + 1),
    }));
    server.answers.set(path(notes[1]), () => ({ type: 'text/html' }));
    server.fail(path(notes[2]));
    expect(await run()).toBe(true);
    expect(notes.map((id) => copy.has(preview(id)))).toEqual([
      false,
      false,
      false,
    ]);
    // A preview that could not be made now is asked for again.
    server.answers.clear();
    await run();
    expect(copy.has(preview(notes[2]))).toBe(true);
  });
});

describe('a later sync', () => {
  it('asks for very little when nothing changed', async () => {
    const { run, server, copy } = await setup();
    await run();
    const before = copy.summary();
    expect(await run()).toBe(true);
    expect(server.requests).toEqual(['/library', FRAME, LIST, NEWEST]);
    expect(copy.summary()).toEqual(before);
  });

  it('downloads only the note that changed, and its new preview', async () => {
    const { run, server, copy, text } = await setup();
    await run();
    server.notes[1].revision = 2;
    server.notes[1].preview.url = `/api/threads/${notes[1]}/preview?v=2`;
    await run();
    const asked = server.requests.filter((path) => path.includes('a1b2'));
    expect(asked.filter((path) => !path.includes(notes[1]))).toEqual([
      expect.stringContaining('/library/collections/'),
    ]);
    expect(asked).toContain(notePath(notes[1]));
    expect(await text(noteKey(notes[1]))).toContain('"revision",2');
    expect(await text(preview(notes[1]))).toContain('v=2');
    expect(copy.summary().notes).toBe(3);
  });

  it('reads the pages again once they are an hour old', async () => {
    const { run, server, state } = await setup();
    await run();
    state.now += HOUR - 1;
    await run();
    expect(server.requests).not.toContain('/api/usage');
    state.now += 1;
    await run();
    expect(server.requests).toContain('/api/usage');
    // Notes that did not change are still not downloaded again.
    expect(server.requests).not.toContain(notePath(notes[0]));
  });

  it('reads the pages less often while nobody looks at the app', async () => {
    const { run, server, state } = await setup();
    await run();
    state.now += 5 * HOUR;
    await run({ inUse: false });
    expect(server.requests).not.toContain('/api/usage');
    state.now += HOUR;
    await run({ inUse: false });
    expect(server.requests).toContain('/api/usage');
  });

  it('reads the pages again after a link was saved, which is no note', async () => {
    const { run, server } = await setup();
    await run();
    const link = { id: uuid(77), revision: 1, updatedAt: 'x', status: 'saved' };
    server.answers.set(NEWEST, () => ({
      body: JSON.stringify({
        items: [link, ...server.notes],
        nextCursor: null,
      }),
    }));
    await run();
    expect(server.requests).toContain(
      '/bookmarks.data?_routes=routes%2Fbookmarks',
    );
    expect(server.requests).not.toContain(notePath(uuid(77)));
  });

  it('keeps the tag of the Library when its frame cannot be read', async () => {
    const { run, server, copy } = await setup();
    await run();
    const tag = copy.tag(LIBRARY_DOCUMENT);
    server.fail(FRAME);
    expect(await run()).toBe(false);
    expect(copy.tag(LIBRARY_DOCUMENT)).toBe(tag);
  });

  it('changes the tag of the Library when its frame changed', async () => {
    const { run, server, copy } = await setup();
    await run();
    const tag = copy.tag(LIBRARY_DOCUMENT);
    await run();
    expect(copy.tag(LIBRARY_DOCUMENT)).toBe(tag);
    server.frame = 'sidebar 2';
    await run();
    expect(copy.tag(LIBRARY_DOCUMENT)).not.toBe(tag);
  });

  it('drops notes that are gone, with everything that came with them', async () => {
    const { run, server, copy } = await setup();
    await run();
    server.notes.splice(0, 1);
    expect(await run()).toBe(true);
    const [gone, kept] = notes;
    for (const key of [noteKey, references, crop, preview]) {
      expect([copy.has(key(gone)), copy.has(key(kept))]).toEqual([false, true]);
    }
  });

  it('keeps an older note that was opened here until it is deleted', async () => {
    const { run, server, copy, state } = await setup();
    await run();
    copy.rememberOpened(notes[0]);
    // Newer notes have pushed it off the list, but the server still has it.
    const list = JSON.stringify({
      items: server.notes.slice(1),
      nextCursor: null,
    });
    server.answers.set(LIST, () => ({ body: list }));
    expect(await run()).toBe(true);
    expect(copy.has(noteKey(notes[0]))).toBe(true);
    expect(copy.has(crop(notes[0]))).toBe(true);

    // Not in the list, so its changes are found by reading it once an hour.
    server.notes[0].revision = 7;
    state.now += HOUR;
    await run();
    expect(server.requests).toContain(notePath(notes[0]));

    server.notes.splice(0, 1);
    state.now += HOUR;
    expect(await run()).toBe(true);
    expect(copy.has(noteKey(notes[0]))).toBe(false);
  });

  it('keeps the last finished version of a note that is being made again', async () => {
    const { run, server, copy } = await setup();
    await run();
    Object.assign(server.notes[0], { status: 'processing', revision: 2 });
    Object.assign(server.notes[1], { status: 'queued', id: uuid(4) });
    expect(await run()).toBe(true);
    expect(server.requests).not.toContain(notePath(notes[0]));
    expect(copy.has(noteKey(notes[0]))).toBe(true);
    expect(copy.has(references(notes[0]))).toBe(true);
    expect(copy.has(noteKey(uuid(4)))).toBe(false);
  });
});

describe('a sync that cannot ask for everything', () => {
  const grid = '/library.data?_routes=routes%2Flibrary';
  const bookmarks = '/bookmarks.data?_routes=routes%2Fbookmarks';
  const [, changed] = notes;

  it.each([
    ['the list of notes', LIST, 'fail'],
    ['the list of notes', LIST, 'drop'],
    ['a changed note', notePath(changed), 'drop'],
    ['the Library', grid, 'fail'],
    ['the Library', grid, 'drop'],
    ['another page', bookmarks, 'drop'],
    ['the sidebar', `/resources/sidebar?owner=${ANNA.id}`, 'fail'],
    ['the sidebar', `/resources/sidebar?owner=${ANNA.id}`, 'drop'],
    ['the collections', '/api/collections', 'fail'],
    ['the collections', '/api/collections', 'drop'],
  ] as const)(
    'deletes nothing when %s is missing (%s: %s)',
    async (_, path, problem) => {
      const { run, server, copy } = await setup();
      await run();
      const [gone] = server.notes.splice(0, 1);
      server.notes[0].revision = 2;
      server[problem](path);
      // A request that never arrived may also end the run. The copy stays as it was.
      expect(await run().catch(() => false)).toBe(false);
      expect(copy.has(noteKey(gone.id))).toBe(true);
      expect(copy.summary().notes).toBe(3);
      expect(copy.has(pageKey('/library'))).toBe(true);
      expect(copy.has(pageKey('/bookmarks'))).toBe(true);

      server.answers.clear();
      expect(await run()).toBe(true);
      expect(copy.has(noteKey(gone.id))).toBe(false);
    },
  );

  it.each([
    ['a changed note', notePath(changed)],
    ['a page', bookmarks],
  ])('is not complete when the server cannot show %s', async (_, path) => {
    const { run, server } = await setup();
    await run();
    server.notes[1].revision = 2;
    server.fail(path);
    expect(await run()).toBe(false);
  });

  it('is not complete without the Library itself', async () => {
    const { run, server } = await setup();
    server.fail('/library');
    expect(await run()).toBe(false);
  });

  it('is complete although a page has nothing that can be shown', async () => {
    const { run, server, copy } = await setup();
    await run();
    const [gone] = server.notes.splice(0, 1);
    server.answers.set(bookmarks, () => ({ body: 'no page data' }));
    expect(await run()).toBe(true);
    // The old version is better than none, and the rest is still tidied up.
    expect(copy.has(pageKey('/bookmarks'))).toBe(true);
    expect(copy.has(noteKey(gone.id))).toBe(false);
  });

  it('asks again next time for a page the server could not show', async () => {
    const { run, server, copy } = await setup();
    server.fail(bookmarks);
    await run();
    server.answers.clear();
    await run();
    expect(copy.has(pageKey('/bookmarks'))).toBe(true);
  });

  it('keeps the old version of a note until the new one is here', async () => {
    const { run, server, text } = await setup();
    await run();
    server.notes[0].revision = 2;
    server.fail(notePath(notes[0]));
    await run();
    expect(await text(noteKey(notes[0]))).toContain('"revision",1');
    server.answers.clear();
    await run();
    expect(await text(noteKey(notes[0]))).toContain('"revision",2');
  });

  it('goes on with the other notes when one fails', async () => {
    const { run, server, copy } = await setup();
    server.drop(notePath(notes[0]));
    expect(await run()).toBe(false);
    expect(notes.map((id) => copy.has(noteKey(id)))).toEqual([
      false,
      true,
      true,
    ]);
  });

  it('asks again for references that did not arrive', async () => {
    const { run, server, text } = await setup();
    await run();
    const path = `/api/threads/${notes[0]}/references`;
    server.notes[0].revision = 2;
    server.fail(path);
    await run();
    server.answers.set(path, () => ({ body: '{"crops":"new"}' }));
    await run();
    expect(await text(references(notes[0]))).toBe('{"crops":"new"}');
  });
});

describe('a sign-in that ended', () => {
  const redirect = '[["SingleFetchRedirect",1],{"_2":3},"redirect","/login"]\n';

  it('stops the sync and stores no sign-in page', async () => {
    const { run, server, copy, text } = await setup();
    await run();
    const old = await text(noteKey(notes[0]));
    server.notes[0].revision = 2;
    server.notes.splice(1, 1);
    server.answers.set(notePath(notes[0]), () => ({
      status: 202,
      body: redirect,
    }));
    expect(await run()).toBe(false);
    expect(await text(noteKey(notes[0]))).toBe(old);
    expect(copy.has(noteKey(notes[1]))).toBe(true);
  });

  it.each([
    ['a redirect', redirect],
    [
      'a failure inside the page',
      encodeRouteData('routes/space', { kind: 'error' }),
    ],
    ['a hotel’s sign-in page', '<html>Welcome to our Wi-Fi</html>'],
  ])('does not mistake %s for a page', async (_, body) => {
    const { run, server, copy, text } = await setup();
    await run();
    const old = await text(noteKey(notes[0]));
    server.notes[0].revision = 2;
    server.answers.set(notePath(notes[0]), () => ({ body }));
    await run();
    expect(await text(noteKey(notes[0]))).toBe(old);
    expect(copy.summary().notes).toBe(3);
  });

  it('does not store a Library that belongs to someone else', async () => {
    const { run, server, copy } = await setup();
    server.owner = 'user-ben';
    await run();
    expect(copy.has(LIBRARY_DOCUMENT)).toBe(false);
  });
});

describe('a new version of the web app', () => {
  it('replaces the old files as one set', async () => {
    const { run, server, copy, text } = await setup();
    await run();
    server.version = 'v2';
    expect(await run()).toBe(true);
    expect(copy.build()?.version).toBe('v2');
    expect(await text(LIBRARY_DOCUMENT)).toContain('manifest-v2.js');
    for (const name of ['manifest', 'page', 'chunk']) {
      expect(copy.has(fileKey(`/assets/${name}-v2.js`))).toBe(true);
      expect(copy.has(fileKey(`/assets/${name}-v1.js`))).toBe(false);
    }
    // The font did not change, so it was not downloaded again.
    expect(server.requests).not.toContain('/assets/font.woff2');
    expect(copy.has(fileKey('/assets/font.woff2'))).toBe(true);
  });

  it.each([
    ['the manifest', '/assets/manifest-v2.js'],
    ['a style sheet', '/assets/app-v2.css'],
    ['a file deep inside', '/assets/chunk-v2.js'],
  ])('keeps the old version whole while %s is missing', async (_, path) => {
    for (const problem of ['fail', 'drop'] as const) {
      const { run, server, copy, text } = await setup();
      await run();
      server.version = 'v2';
      server[problem](path);
      await run();
      expect(copy.build()?.version).toBe('v1');
      expect(await text(LIBRARY_DOCUMENT)).toContain('manifest-v1.js');
      for (const name of ['manifest', 'page', 'chunk']) {
        expect(copy.has(fileKey(`/assets/${name}-v1.js`))).toBe(true);
      }
      // The next run finishes it.
      server.answers.clear();
      await run();
      expect(copy.build()?.version).toBe('v2');
      expect(await text(LIBRARY_DOCUMENT)).toContain('manifest-v2.js');
      expect(copy.has(fileKey(path))).toBe(true);
    }
  });

  it('stores headers with the page that needs them, and with nothing else', async () => {
    const { run, copy } = await setup();
    await run();
    const library = await copy.read(LIBRARY_DOCUMENT);
    expect(library?.headers).toEqual({
      'content-security-policy': "frame-ancestors 'none'",
    });
    // The index holds them, and it has hundreds of entries.
    for (const key of [noteKey(notes[0]), references(notes[0])]) {
      expect((await copy.read(key))?.headers).toBeUndefined();
    }
  });

  it('is not held up by a note that writes about files', async () => {
    const { run, server, copy } = await setup();
    server.words = "import App from './App.tsx'; see `/assets/index.js`";
    expect(await run()).toBe(true);
    expect(copy.build()?.version).toBe('v1');
    server.version = 'v2';
    expect(await run()).toBe(true);
    expect(copy.build()?.version).toBe('v2');
  });

  it('is not used with the page of the old one', async () => {
    const { run, server, copy, text } = await setup();
    await run();
    server.version = 'v2';
    server.drop(FRAME);
    await expect(run()).rejects.toThrow('Failed to fetch');
    expect(copy.build()?.version).toBe('v1');
    expect(await text(LIBRARY_DOCUMENT)).toContain('manifest-v1.js');
    server.answers.clear();
    await run();
    expect(copy.build()?.version).toBe('v2');
    expect(await text(LIBRARY_DOCUMENT)).toContain('manifest-v2.js');
  });

  it('does not make every try read all pages again while a file is missing', async () => {
    const { run, server } = await setup();
    server.fail('/assets/manifest-v1.js', 404);
    expect(await run()).toBe(false);
    const first = server.requests.length;
    expect(await run()).toBe(false);
    expect(server.requests.length).toBeLessThan(first / 2);
  });

  it('does not take an error page for a script', async () => {
    const { run, server, copy } = await setup();
    server.answers.set('/assets/manifest-v1.js', () => ({
      type: 'text/html; charset=utf-8',
      body: '<html></html>',
    }));
    await run();
    expect(copy.has(fileKey('/assets/manifest-v1.js'))).toBe(false);
    expect(copy.has(LIBRARY_DOCUMENT)).toBe(false);
  });
});

describe('an account change while syncing', () => {
  // Each step of a run, by the request that is on its way when the account changes.
  const steps = [
    '/library',
    '/assets/page-v2.js',
    FRAME,
    LIST,
    '/api/usage',
    `/api/threads/${notes[0]}/references`,
    notePath(notes[0]),
    `/api/threads/${notes[0]}/preview?v=2`,
  ];

  it.each(steps)('brings nothing back after %s', async (step) => {
    const { run, server, copy, changeAccount } = await setup();
    await run();
    server.version = 'v2';
    server.notes[0].revision = 2;
    server.notes[0].preview.url = `/api/threads/${notes[0]}/preview?v=2`;
    server.onRequest = async (path) => {
      if (path === step) await changeAccount();
    };
    expect(await run()).toBe(false);
    expect(copy.owner()?.id).toBe('user-ben');
    expect(copy.summary()).toEqual({
      notes: 0,
      bytes: 0,
      syncedAt: undefined,
    });
    expect(copy.build()).toBeUndefined();
  });

  it.each(steps)('stops, and deletes nothing, after %s', async (step) => {
    const { run, server, copy, state } = await setup();
    await run();
    const [gone] = server.notes.splice(2, 1);
    server.version = 'v2';
    server.notes[0].revision = 2;
    server.notes[0].preview.url = `/api/threads/${notes[0]}/preview?v=2`;
    let after = 0;
    server.onRequest = async (path) => {
      if (!state.mayContinue) after++;
      if (path === step) state.mayContinue = false;
    };
    expect(await run()).toBe(false);
    expect(after).toBe(0);
    expect(copy.has(noteKey(gone.id))).toBe(true);
    expect(copy.has(LIBRARY_DOCUMENT)).toBe(true);
  });
});

describe('noteSaved', () => {
  it('leaves the index alone, however often a note is saved', async () => {
    const { run, copy, sync, text } = await setup();
    await run();
    const [id] = notes;
    const save = vi.spyOn(copy, 'write');
    const saved = { text: 'Oolong', revision: 2 };
    await copy.write(noteKey(id), {
      type: 'text/x-script',
      body: Buffer.from(
        encodeRouteData('routes/library.thread', {
          notes: [{ id: 'n', text: 'Green tea', revision: 1 }],
        }),
      ),
    });
    save.mockClear();
    await sync.noteSaved(id, 'n', saved);
    expect(await text(noteKey(id))).toContain('Oolong');
    expect(save).not.toHaveBeenCalled();
  });
});

describe('refreshNote', () => {
  it('stores a note that was just opened or changed', async () => {
    const { server, copy, refreshNote, run, text } = await setup();
    await refreshNote(notes[0]);
    expect(copy.has(noteKey(notes[0]))).toBe(true);
    expect(copy.has(references(notes[0]))).toBe(true);
    await run();
    server.notes[0].revision = 2;
    await refreshNote(notes[0]);
    expect(await text(noteKey(notes[0]))).toContain('"revision",2');
  });

  it('removes a deleted note, but keeps one the server cannot show now', async () => {
    const { run, server, copy, refreshNote } = await setup();
    await run();
    for (const status of [202, 500, 503]) {
      server.fail(notePath(notes[0]), status);
      await refreshNote(notes[0]);
      expect(copy.has(noteKey(notes[0]))).toBe(true);
    }
    server.fail(notePath(notes[0]), 404);
    await refreshNote(notes[0]);
    expect(copy.has(noteKey(notes[0]))).toBe(false);
  });

  it.each([`/api/threads/${notes[0]}/references`, notePath(notes[0])])(
    'stores nothing when the account changes during %s',
    async (step) => {
      const { server, copy, refreshNote, changeAccount } = await setup();
      server.onRequest = async (path) => {
        if (path === step) await changeAccount();
      };
      await refreshNote(notes[0]);
      expect(copy.summary().bytes).toBe(0);
    },
  );

  it('is not undone by a sync that began before the note was opened', async () => {
    const { run, server, copy, refreshNote } = await setup();
    const [old] = server.notes;
    const list = JSON.stringify({
      items: server.notes.slice(1),
      nextCursor: null,
    });
    server.answers.set(LIST, () => ({ body: list }));
    server.onRequest = async (path) => {
      if (path !== notePath(notes[2])) return;
      copy.rememberOpened(old.id);
      await refreshNote(old.id);
    };
    expect(await run()).toBe(true);
    expect(copy.has(noteKey(old.id))).toBe(true);
    expect(copy.has(references(old.id))).toBe(true);
  });
});
