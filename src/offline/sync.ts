import {
  fileKey,
  LIBRARY_DOCUMENT,
  LIBRARY_PATH,
  LIBRARY_ROUTE,
  NOTE_ROUTE,
  noteKey,
  pageKey,
} from './copy-keys';
import type { BuildInfo, LocalCopy, StoredFile } from './local-copy';
import { findPaths, isUnusableData, replaceNote } from './router-data';

// Keeps the local copy up to date: the app's own files, the main pages, and the newest notes with
// their images. Only what changed is downloaded again. One run is a few requests when nothing did.

export interface Download {
  status: number;
  type: string;
  body: Buffer;
  headers: Record<string, string>;
}

export interface SyncDeps {
  copy: LocalCopy;
  /** Downloads a path with the checked account's cookies. Rejects on a redirect. */
  download(path: string, cookies: string): Promise<Download>;
  hash(text: string): string;
  now(): number;
}

export interface SyncAccount {
  id: string;
  cookies: string;
}

export const NOTES_KEPT = 200;
const NOTES_PER_REQUEST = 50;
const LIBRARY_PAGES = 10;
const COLLECTIONS_KEPT = 40;
// Nearly all of a first sync is waiting for answers, so this decides how long it takes.
const AT_ONCE = 12;
const LARGEST_IMAGE = 8 * 1024 * 1024;
export const LARGEST_COPY = 500 * 1024 * 1024;
const PAGES_FRESH_MS = 60 * 60_000;
// Nobody looks at the app. The pages then only have to be good enough for a sudden start offline.
const PAGES_FRESH_UNUSED_MS = 6 * 60 * 60_000;
// The files stay after an interruption only if the index names them.
const NOTES_PER_SAVE = 25;

const PAGES: readonly (readonly [path: string, route: string])[] = [
  ['/library/collections', 'routes/collections'],
  ['/library/spaces?picker=1', 'routes/spaces'],
  ['/bookmarks', 'routes/bookmarks'],
  ['/guides', 'routes/guides'],
  ['/follows', 'routes/follows'],
  ['/flashcards', 'routes/flashcards'],
  ['/settings', 'routes/settings'],
  ['/settings/help', 'routes/settings.help'],
  ['/settings/import', 'routes/settings.import'],
  ['/resources/continue', 'routes/resources.continue'],
  ['/resources/thread-stats', 'routes/resources.thread-stats'],
  ['/resources/collections', 'routes/resources.collections'],
];
const API_ANSWERS = [
  '/api/auth/get-session',
  '/api/categories',
  '/api/billing',
  '/api/usage',
];
const SITE_FILES = [
  '/sw.js',
  '/manifest.webmanifest',
  '/favicon.ico',
  '/favicon.svg',
  '/icons/apple-touch-icon.png',
];
const PAGE_HEADERS = [
  'content-security-policy',
  'referrer-policy',
  'permissions-policy',
];

const BUILD_FILE = /\/assets\/manifest-([\w-]+)\.js/;
// "/assets/x.js" and "/brand/y.svg" anywhere; "./x.js" and "assets/x.css" as scripts write them.
const SITE_PATH = /["'(`](\/(?:assets|brand|icons)\/[\w./-]+\.\w+)/g;
const SIBLING_PATH = /["'(`](?:\.\/|assets\/)([\w.-]+\.\w+)/g;
// What the page itself loads. Its text can name files too, and those need not exist.
const LOADED_FILE = /(?:href|src)="(\/assets\/[\w./-]+)"/g;
const NOTE_IMAGE =
  /\/api\/threads\/[0-9a-f-]{36}\/(?:crops\/[0-9a-f-]{36}|source-favicon)/g;

/** The files a script, style sheet or page refers to. */
export function referencedFiles(text: string): string[] {
  const found = new Set<string>();
  for (const [, path] of text.matchAll(SITE_PATH)) found.add(path);
  for (const [, name] of text.matchAll(SIBLING_PATH)) {
    found.add(`/assets/${name}`);
  }
  return [...found].filter((path) => !path.includes('..'));
}

interface NoteRow {
  id: string;
  revision: number;
  updatedAt: string;
  status: string;
  preview?: { url?: string } | null;
  previewUrl?: string | null;
}

export class SyncStopped extends Error {}

/**
 * Runs the jobs a few at a time. One failed job does not stop the others. Resolves to the number
 * that failed, so the caller never mistakes "could not ask" for "no longer there".
 */
async function each<T>(
  items: readonly T[],
  job: (item: T) => Promise<void>,
): Promise<number> {
  const queue = items.values();
  let failed = 0;
  let stopped: SyncStopped | undefined;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (const item of queue) {
        if (stopped) return;
        try {
          await job(item);
        } catch (error) {
          if (error instanceof SyncStopped) stopped = error;
          else failed++;
        }
      }
    }),
  );
  if (stopped) throw stopped;
  return failed;
}

export function createSync({ copy, download, hash, now }: SyncDeps) {
  // Survives between runs only in memory: after a restart the pages are simply read once more.
  let lastPages: { tag: string; at: number; keys: string[] } | undefined;
  // Changes the list of notes does not show, such as a new collection.
  let changes = 0;

  /** Resolves true when the copy is complete, false when it stopped early and can go on later. */
  async function run(
    account: SyncAccount,
    mayContinue: () => boolean,
    inUse = true,
  ): Promise<boolean> {
    const generation = copy.generation();
    const pagesFreshFor = inUse ? PAGES_FRESH_MS : PAGES_FRESH_UNUSED_MS;
    let notesRead = 0;
    const keep = new Set<string>();
    // Raised by anything that could not be asked. The copy is then added to, but never pruned.
    let failures = 0;

    async function all<T>(
      items: readonly T[],
      job: (item: T) => Promise<void>,
    ): Promise<void> {
      // Added afterwards: the jobs raise the same number while they run.
      const failed = await each(items, job);
      failures += failed;
    }

    async function get(path: string): Promise<Download> {
      if (!mayContinue() || copy.generation() !== generation) {
        throw new SyncStopped('The sync was stopped.');
      }
      return download(path, account.cookies);
    }

    async function put(
      key: string,
      file: StoredFile,
      tag?: string,
      ticket?: number,
    ) {
      if (!mayContinue() || copy.generation() !== generation) {
        throw new SyncStopped('The sync was stopped.');
      }
      // Only a whole page needs its headers again. For all others they would only fill the index.
      const { type, body, headers } = file;
      const kept =
        key === LIBRARY_DOCUMENT ? { type, body, headers } : { type, body };
      await copy.write(key, kept, tag, ticket);
    }

    /** Stores a page's data. An old version stays when the server cannot answer now. */
    async function page(
      path: string,
      route: string,
      key = pageKey(path),
      tag?: string,
    ): Promise<string | undefined> {
      const url = new URL(path, 'https://copy.invalid');
      url.searchParams.set('_routes', route);
      const ticket = copy.ticket();
      const answer = await get(`${url.pathname}.data${url.search}`);
      const body = answer.body.toString('utf8');
      if (answer.status === 404) return undefined;
      if (answer.status === 202 && body.includes('/login')) {
        throw new SyncStopped('The session has ended.');
      }
      // A redirect means the account does not have this page.
      if (answer.status === 202) return undefined;
      if (answer.status !== 200 || isUnusableData(body)) {
        // A page that answers, but with nothing to show, must not keep the rest from being done.
        if (answer.status !== 200) failures++;
        if (copy.has(key)) keep.add(key);
        return undefined;
      }
      await put(key, { type: 'text/x-script', body: answer.body }, tag, ticket);
      keep.add(key);
      return body;
    }

    async function image(path: string): Promise<void> {
      const key = fileKey(path);
      keep.add(key);
      if (copy.tag(key) === path) return;
      if (copy.summary().bytes > LARGEST_COPY) return;
      const answer = await get(path);
      if (
        answer.status === 200 &&
        answer.type.startsWith('image/') &&
        answer.body.length <= LARGEST_IMAGE
      ) {
        await put(key, answer, path);
      }
    }

    /** Downloads every file of a new version of the web app. Undefined when one is missing. */
    async function appFiles(
      version: string,
      html: string,
    ): Promise<BuildInfo | undefined> {
      const seen = new Set<string>(SITE_FILES);
      let next = [
        `/assets/manifest-${version}.js`,
        ...referencedFiles(html),
        ...SITE_FILES,
      ];
      const optional = new Set(SITE_FILES);
      let complete = true;
      while (next.length > 0) {
        const found = new Set<string>();
        const failed = await each(next, async (path) => {
          seen.add(path);
          const key = fileKey(path);
          let file: StoredFile | null = null;
          // A file with a hash in its name never changes, so the copy's own is as good.
          if (path.startsWith('/assets/')) file = await copy.read(key);
          if (!file) {
            const answer = await get(path);
            if (answer.status !== 200 || answer.type.startsWith('text/html')) {
              // Some names in scripts are not files. Only build files must all be there.
              if (path.startsWith('/assets/') && answer.status >= 500) {
                complete = false;
              }
              return;
            }
            file = { type: answer.type, body: answer.body };
            await put(key, file);
          }
          if (optional.has(path)) return;
          if (/javascript|css/.test(file.type)) {
            for (const ref of referencedFiles(file.body.toString('utf8'))) {
              found.add(ref);
            }
          }
        });
        if (failed > 0) complete = false;
        next = [...found].filter((path) => !seen.has(path));
      }
      const files = [...seen].map(fileKey).filter((key) => copy.has(key));
      const needed = [
        `/assets/manifest-${version}.js`,
        ...[...html.matchAll(LOADED_FILE)].map(([, path]) => path),
      ];
      if (needed.some((path) => !copy.has(fileKey(path)))) complete = false;
      return complete ? { version, files } : undefined;
    }

    /** The Library as a whole page, stored only once all the files it needs are here. */
    async function libraryDocument(): Promise<void> {
      const answer = await get(LIBRARY_PATH);
      const html = answer.body.toString('utf8');
      const version = BUILD_FILE.exec(html)?.[1];
      if (
        answer.status !== 200 ||
        version === undefined ||
        // The page names its account. Anything else is a sign-in or error page.
        !html.includes(account.id)
      ) {
        failures++;
        return;
      }
      const isNew = copy.build()?.version !== version;
      const build = isNew ? await appFiles(version, html) : undefined;
      if (isNew && !build) {
        // Nothing is pruned after a failure, so the next run asks only for what is missing.
        failures++;
        return;
      }
      const headers = Object.fromEntries(
        PAGE_HEADERS.flatMap((name) =>
          answer.headers[name] ? [[name, answer.headers[name]]] : [],
        ),
      );
      // Names, settings and the sidebar are read only when the page itself loads, so the tag tells
      // whether an open page still shows the current ones.
      const frame = await get(
        `${LIBRARY_PATH}.data?_routes=${encodeURIComponent('routes/workspace')}`,
      );
      if (frame.status !== 200) failures++;
      await put(
        LIBRARY_DOCUMENT,
        { type: 'text/html; charset=utf-8', body: answer.body, headers },
        frame.status === 200
          ? `${version}:${hash(frame.body.toString('utf8'))}`
          : copy.tag(LIBRARY_DOCUMENT),
      );
      // Together with its page: an old page would ask for files by the names of the new version.
      if (build && copy.generation() === generation) copy.setBuild(build);
    }

    async function listOnce(
      params: Record<string, string>,
    ): Promise<{ items: NoteRow[]; nextCursor: string | null } | null> {
      const query = new URLSearchParams({
        limit: `${NOTES_PER_REQUEST}`,
        ...params,
      });
      const answer = await get(`/api/threads?${query}`);
      return answer.status === 200
        ? JSON.parse(answer.body.toString('utf8'))
        : null;
    }

    async function listNotes(): Promise<NoteRow[] | null> {
      const rows: NoteRow[] = [];
      let cursor: string | null = null;
      do {
        // As the Library asks. Saved links have no notes to keep.
        const list = await listOnce({
          hideBookmarks: 'true',
          ...(cursor ? { cursor } : {}),
        });
        if (!list) return null;
        rows.push(...list.items);
        cursor = list.nextCursor;
      } while (cursor && rows.length < NOTES_KEPT);
      return rows.slice(0, NOTES_KEPT);
    }

    /** `row` is missing for a note that is too old for the list; those are read once an hour. */
    async function note(id: string, row?: NoteRow, reread = false) {
      const key = noteKey(id);
      const references = fileKey(`/api/threads/${id}/references`);
      const tag = row && `${row.revision}:${row.updatedAt}`;
      const preview = row?.preview?.url ?? row?.previewUrl;
      if (preview?.startsWith('/api/threads/')) await image(preview);

      const isCurrent = row ? copy.tag(key) === tag : !reread;
      if (isCurrent && copy.has(key) && copy.has(references)) {
        keep.add(key);
        keep.add(references);
      } else {
        const answer = await get(`/api/threads/${id}/references`);
        const arrived = answer.status === 200 || answer.status === 404;
        if (answer.status === 200) await put(references, answer);
        if (answer.status !== 404 && copy.has(references)) keep.add(references);
        if (!arrived) failures++;
        // Last, so a note that is here has everything it shows. Its tag says that it is complete.
        const complete = arrived ? tag : undefined;
        await page(`/library/t/${id}`, NOTE_ROUTE, key, complete);
        if (answer.status === 404 && !copy.has(key)) copy.forgetOpened(id);
        if (++notesRead % NOTES_PER_SAVE === 0) await copy.save();
      }
      const file = await copy.read(references);
      const images = file?.body.toString('utf8').match(NOTE_IMAGE) ?? [];
      for (const path of new Set(images)) await image(path);
    }

    async function libraryPages(): Promise<void> {
      let path: string | undefined = LIBRARY_PATH;
      for (
        let count = 0;
        path !== undefined && count < LIBRARY_PAGES;
        count++
      ) {
        const body: string | undefined = await page(path, LIBRARY_ROUTE);
        const next: string | undefined =
          body && findPaths(body, `${LIBRARY_PATH}?cursor=`)[0];
        path = next === path ? undefined : next;
      }
    }

    async function collections(): Promise<void> {
      const sidebar = `/resources/sidebar?owner=${encodeURIComponent(account.id)}`;
      const paths = new Set<string>();
      const [spaces, lists] = await Promise.all([
        get(sidebar),
        get('/api/collections'),
      ]);
      if (spaces.status !== 200 || lists.status !== 200) failures++;
      if (spaces.status === 200) {
        await put(fileKey(sidebar), spaces);
        keep.add(fileKey(sidebar));
        for (const [path] of spaces.body
          .toString('utf8')
          .matchAll(/\/library\/spaces\/[\w:.%-]+/g)) {
          paths.add(path);
        }
      }
      if (lists.status === 200) {
        const { items } = JSON.parse(lists.body.toString('utf8')) as {
          items: { id: string }[];
        };
        for (const { id } of items) paths.add(`/library/collections/${id}`);
      }
      await all([...paths].slice(0, COLLECTIONS_KEPT), async (path) => {
        await page(
          path,
          path.startsWith('/library/spaces/')
            ? 'routes/space'
            : 'routes/collection',
        );
      });
    }

    try {
      await libraryDocument();
      if (copy.has(LIBRARY_DOCUMENT)) keep.add(LIBRARY_DOCUMENT);
      for (const key of copy.build()?.files ?? []) keep.add(key);
      // The app can open from here on, so this is worth keeping even if the rest is interrupted.
      await copy.save();

      const rows = await listNotes();
      if (!rows) return false;
      // Whatever was saved last, links included, so that the Bookmarks page follows too.
      const newest = (await listOnce({}))?.items ?? [];
      const tag = hash(
        JSON.stringify([
          changes,
          [...rows, ...newest].map((row) => [
            row.id,
            row.revision,
            row.updatedAt,
          ]),
        ]),
      );
      const pagesFresh =
        lastPages?.tag === tag &&
        now() - lastPages.at < pagesFreshFor &&
        copy.has(pageKey(LIBRARY_PATH));
      if (pagesFresh && lastPages) {
        for (const key of lastPages.keys) keep.add(key);
      } else {
        const before = new Set(keep);
        const failedBefore = failures;
        await libraryPages();
        await all(PAGES, async ([path, route]) => {
          await page(path, route);
        });
        await collections();
        await all(API_ANSWERS, async (path) => {
          const answer = await get(path);
          const key = fileKey(path);
          if (answer.status === 200) await put(key, answer);
          if (copy.has(key)) keep.add(key);
        });
        // Whatever else is missing, these need not be read again with every try.
        if (failures === failedBefore) {
          lastPages = {
            tag,
            at: now(),
            keys: [...keep].filter((key) => !before.has(key)),
          };
        }
      }

      const listed = new Map(rows.map((row) => [row.id.toLowerCase(), row]));
      const older = copy.opened().filter((id) => !listed.has(id));
      await all([...listed], async ([id, row]) => {
        if (row.status === 'queued' || row.status === 'processing') {
          // Not finished yet. Whatever is here from before is still the best there is.
          for (const key of [
            noteKey(id),
            fileKey(`/api/threads/${id}/references`),
          ]) {
            if (copy.has(key)) keep.add(key);
          }
          return;
        }
        await note(id, row);
      });
      await all(older, (id) => note(id, undefined, !pagesFresh));

      if (failures > 0) return false;
      if (!mayContinue() || copy.generation() !== generation) return false;
      // Opened while this was running, and stored by refreshNote.
      for (const id of copy.opened()) {
        if (listed.has(id) || older.includes(id)) continue;
        keep.add(noteKey(id));
        keep.add(fileKey(`/api/threads/${id}/references`));
      }
      await copy.keepOnly(keep);
      copy.setSyncedAt(now());
      return true;
    } catch (error) {
      if (error instanceof SyncStopped) return false;
      throw error;
    } finally {
      if (copy.generation() === generation) await copy.save();
    }
  }

  /** Reads one note again, right after it was opened or changed. */
  async function refreshNote(id: string, cookies: string): Promise<void> {
    const generation = copy.generation();
    const ticket = copy.ticket();
    const references = `/api/threads/${id}/references`;
    if (!copy.has(fileKey(references))) {
      const answer = await download(references, cookies);
      if (copy.generation() !== generation) return;
      if (answer.status === 200) {
        const { type, body } = answer;
        await copy.write(fileKey(references), { type, body });
      }
    }
    const route = encodeURIComponent(NOTE_ROUTE);
    const answer = await download(
      `/library/t/${id}.data?_routes=${route}`,
      cookies,
    );
    if (copy.generation() !== generation) return;
    if (answer.status === 404) {
      await copy.remove(noteKey(id));
      copy.forgetOpened(id);
    } else if (
      answer.status === 200 &&
      !isUnusableData(answer.body.toString('utf8'))
    ) {
      if (copy.has(noteKey(id))) {
        await copy.updateBody(noteKey(id), answer.body, ticket);
      } else {
        await copy.write(
          noteKey(id),
          { type: 'text/x-script', body: answer.body },
          undefined,
          ticket,
        );
      }
    }
    await copy.save();
  }

  // One at a time: two notes of the same page can be saved at the same moment.
  let storing: Promise<unknown> = Promise.resolve();

  /**
   * Puts an edit the server has into the stored page at once. Without it, a connection that drops
   * at that moment would bring the text from before the edit back.
   */
  function noteSaved(
    threadId: string,
    noteId: string,
    saved: { text: string; revision: number },
  ): Promise<void> {
    const result = storing.then(() => storeSaved(threadId, noteId, saved));
    storing = result.catch(() => {});
    return result;
  }

  async function storeSaved(
    threadId: string,
    noteId: string,
    saved: { text: string; revision: number },
  ): Promise<void> {
    const key = noteKey(threadId.toLowerCase());
    const file = await copy.read(key);
    if (!file) return;
    const body = replaceNote(file.body.toString('utf8'), noteId, saved);
    // An old text is worse than none: typing there would undo the edit.
    if (body === null) await copy.remove(key);
    else await copy.updateBody(key, Buffer.from(body));
    await copy.save();
  }

  return {
    run,
    refreshNote,
    noteSaved,
    /** Something other than a note has changed, so the next run reads all pages again. */
    pagesChanged(): void {
      changes++;
    },
  };
}

export type Sync = ReturnType<typeof createSync>;
