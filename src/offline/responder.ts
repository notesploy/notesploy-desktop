import {
  dataPagePath,
  fileKey,
  LIBRARY_DOCUMENT,
  LIBRARY_PATH,
  LIBRARY_ROUTE,
  noteIdFrom,
  noteKey,
  pageKey,
  storedRouteFor,
} from './copy-keys';
import type { LocalCopy, StoredFile } from './local-copy';
import type { Outbox } from './outbox';
import {
  encodeActionData,
  encodeRouteData,
  hasNote,
  renameRoute,
  replaceNote,
  type Json,
} from './router-data';

// Answers the page's requests to Notesploy from this computer. It is only in use while Notesploy
// cannot be reached, for the moment the app opens, and while saved changes are being sent.

/**
 * 'opening': pages and app files come from the copy when it has them, the rest from the network.
 * The pages read their data again right after, so what is shown is old for a moment at most.
 * 'offline': everything comes from the copy, and changes go to the outbox.
 * 'sending': the network is back, but note edits still go through the outbox, in order.
 */
export type ResponderMode = 'opening' | 'offline' | 'sending';

export interface ResponderDeps {
  appOrigin: string;
  copy: LocalCopy;
  outbox: Outbox;
  mode(): ResponderMode;
  /** The account whose copy may be shown now, or undefined when nothing may be. */
  reader(): string | undefined;
  /** The account that changes made now belong to. */
  author(): string | undefined;
  /** Sends the request on to the network, past this responder. Page redirects come back as such. */
  network(request: Request): Promise<Response>;
  /** Whether a missing page is worth one try on the network. */
  mayStillBeOnline(): boolean;
  /** The system's view of the network, for the words. False is reliable, true is not. */
  isNetworkUp?(): boolean;
  /** Resolves once it is certain that Notesploy cannot be reached, and never otherwise. */
  unreachable(): Promise<void>;
  /** A page that opens inside the app once the Library has loaded. */
  openAfterLibrary(path: string): void;
  /** The Library was handed out as a whole page, from the copy. */
  libraryServed(): void;
  isAppPage(pathname: string): boolean;
  signOut(): Promise<void>;
  /** A note edit is in the outbox now. */
  noteKept(): void;
  /** Something that needs a connection was asked for by a whole page, which stays as it is. */
  refused(): void;
  /** The page of a note, when the page that names it is not certain. */
  threadOf: ThreadLookup;
  hash(text: string): string;
}

export type ThreadLookup = (
  noteId: string,
  named: string | undefined,
) => Promise<string | undefined>;

export const OFFLINE_MESSAGE =
  'You’re offline. Try this again when you’re connected.';
export const EDIT_KEPT_MESSAGE =
  'You’re offline. Your change is kept on this computer and will be sent when you’re back online.';
export const CAPTURE_KEPT_MESSAGE =
  'Saved on this computer. It goes to your Library when you’re back online. You can close this.';
/** The same, when the computer has a network and only Notesploy does not answer. */
const WHILE_UNREACHABLE: Record<string, string> = {
  [OFFLINE_MESSAGE]:
    'Can’t reach Notesploy right now. Try this again in a few minutes.',
  [EDIT_KEPT_MESSAGE]:
    'Can’t reach Notesploy right now. Your change is kept on this computer and will be sent when Notesploy answers again.',
  [CAPTURE_KEPT_MESSAGE]:
    'Saved on this computer. It goes to your Library when Notesploy can be reached. You can close this.',
};
/** Words for one of the messages above that do not blame the user's network without a reason. */
export const messageFor = (message: string, networkUp?: boolean): string =>
  networkUp === true ? (WHILE_UNREACHABLE[message] ?? message) : message;
export const UNCERTAIN_MESSAGE =
  'The connection was lost. Check whether this was saved before you try again.';

// Set by the page bridge, which has its own copies of these names.
/**
 * On requests the page has already sent once without an answer, so they may have arrived. A note
 * save lists the hashes of the texts this page sent before, answered or not.
 */
export const TRIED_HEADER = 'x-notesploy-tried';
/** On answers to a save that is kept here, and not on the server yet. */
export const KEPT_HEADER = 'x-notesploy-kept';
/** On a note edit: the hash of the version it began with. Another window may have changed it since. */
export const FROM_HEADER = 'x-notesploy-from';

const CAPTURE_KEY = /^[\x21-\x7e]{1,200}$/;
/** The longest text a note can have on the server. */
export const NOTE_LIMIT = 50_000;

// Data the visible page loads beside its own. A failure here would replace the whole page with an
// error, so when the copy has none, the page is told there is nothing to show.
const EMPTY_DATA: Record<string, [route: string, data: Json]> = {
  '/resources/continue': ['routes/resources.continue', null],
  '/resources/thread-stats': ['routes/resources.thread-stats', null],
  '/resources/collections': ['routes/resources.collections', { items: [] }],
  '/library/spaces': ['routes/spaces', { items: [] }],
};

// The answer the Library itself gives when a further page of notes could not be loaded.
const NO_MORE_NOTES: Json = {
  library: { items: [], nextCursor: null },
  rule: {},
  nextPage: null,
  firstPage: null,
  hybridPath: null,
  pageSearch: '',
  appendError: true,
};

function answer(
  body: BodyInit | null,
  type: string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

function pageData(body: string, status = 200): Response {
  // The header tells React Router that this is an answer from the app, not a broken connection.
  return answer(body, 'text/x-script; charset=utf-8', status, {
    'x-remix-response': 'yes',
  });
}

const formError = (message: string, extra: { [key: string]: Json } = {}) =>
  pageData(encodeActionData({ error: message, ...extra }), 503);

function apiError(message: string): Response {
  return answer(
    JSON.stringify({ error: { code: 'OFFLINE', message, retryable: true } }),
    'application/json',
    503,
  );
}

const redirectTo = (path: string) =>
  answer(null, 'text/html', 302, { location: path });

/**
 * The editor's last save can be posted to the page the user has already moved on to, which names
 * another note or none. Only notes opened here can be open in the editor.
 */
export function createThreadLookup({
  copy,
  outbox,
  reader,
}: Pick<ResponderDeps, 'copy' | 'outbox' | 'reader'>): ThreadLookup {
  return async (noteId, named) => {
    if (noteId === '') return undefined;
    const holdsNote = async (threadId: string) => {
      if (reader() === undefined) return false;
      const file = await copy.read(noteKey(threadId));
      return file !== null && hasNote(file.body.toString('utf8'), noteId);
    };
    if (named !== undefined && (await holdsNote(named))) return named;
    const owner = reader();
    const edited =
      owner === undefined
        ? undefined
        : outbox
            .items(owner)
            .find((item) => item.kind === 'note' && item.noteId === noteId);
    if (edited?.kind === 'note') return edited.threadId;
    for (const threadId of copy.opened()) {
      if (await holdsNote(threadId)) return threadId;
    }
    return named;
  };
}

export function createResponder(deps: ResponderDeps) {
  const { copy, outbox } = deps;

  const inWords = (message: string) =>
    messageFor(message, deps.isNetworkUp?.());
  const failedForm = (message: string, extra?: { [key: string]: Json }) =>
    formError(inWords(message), extra);
  const apiFailure = () => apiError(inWords(OFFLINE_MESSAGE));

  /** Checks again after reading: the account may have changed or signed out meanwhile. */
  async function read(key: string): Promise<StoredFile | null> {
    const reader = deps.reader();
    if (reader === undefined) return null;
    const file = await copy.read(key);
    return deps.reader() === reader ? file : null;
  }

  async function stored(key: string): Promise<Response | null> {
    const file = await read(key);
    if (!file) return null;
    return answer(new Uint8Array(file.body), file.type, 200, {
      'content-length': String(file.body.length),
      ...file.headers,
    });
  }

  /** Every route of the stored build, whichever ones the page asks about. */
  async function routeManifest(): Promise<Response> {
    const build = copy.build();
    const file =
      build && (await read(fileKey(`/assets/manifest-${build.version}.js`)));
    let routes: unknown;
    try {
      const source = file?.body.toString('utf8') ?? '';
      const json = source.slice(
        source.indexOf('{'),
        source.lastIndexOf('}') + 1,
      );
      routes = (JSON.parse(json) as { routes?: unknown }).routes;
    } catch {
      routes = undefined;
    }
    return answer(JSON.stringify(routes ?? {}), 'application/json');
  }

  /** Puts the user's unsent edits into a note's page data. Null when that is not possible. */
  function withEdits(page: string, noteId: string): string | null {
    const reader = deps.reader();
    if (reader === undefined) return null;
    let body: string | null = page;
    for (const item of outbox.items(reader)) {
      if (item.kind !== 'note' || item.state !== 'waiting') continue;
      if (item.threadId.toLowerCase() !== noteId || body === null) continue;
      body = replaceNote(body, item.noteId, {
        text: item.text,
        revision: item.baseRevision,
      });
    }
    return body;
  }

  async function noteWithEdits(noteId: string): Promise<string | null> {
    const file = await read(noteKey(noteId));
    return file ? withEdits(file.body.toString('utf8'), noteId) : null;
  }

  async function loadPageData(
    url: URL,
    path: string,
  ): Promise<Response | null> {
    const routes = url.searchParams.get('_routes');
    const noteId = noteIdFrom(path);
    if (noteId !== undefined && routes !== LIBRARY_ROUTE) {
      const body = await noteWithEdits(noteId);
      if (body === null) return null;
      const from = storedRouteFor(routes);
      const renamed =
        from !== undefined && routes !== null
          ? renameRoute(body, from, routes)
          : body;
      return renamed === null ? null : pageData(renamed);
    }
    const file = await read(pageKey(path + url.search, routes));
    return file ? pageData(file.body.toString('utf8')) : null;
  }

  function emptyPageData(url: URL, path: string): Response | null {
    if (deps.reader() === undefined) return null;
    if (url.searchParams.get('append') === '1') {
      // The Library, or a collection, which is built the same way.
      const route = url.searchParams.get('_routes') ?? LIBRARY_ROUTE;
      return pageData(encodeRouteData(route, NO_MORE_NOTES));
    }
    const empty = EMPTY_DATA[path];
    return empty ? pageData(encodeRouteData(...empty)) : null;
  }

  async function networkOr(
    request: Request,
    fallback: () => Response,
  ): Promise<Response> {
    if (!deps.mayStillBeOnline()) return fallback();
    return Promise.race([
      deps.network(request).catch(fallback),
      deps.unreachable().then(fallback),
    ]);
  }

  async function openPage(url: URL): Promise<Response | null> {
    if (deps.reader() === undefined || !copy.has(LIBRARY_DOCUMENT)) return null;
    if (url.pathname === LIBRARY_PATH && url.search === '') {
      const page = await stored(LIBRARY_DOCUMENT);
      if (page) deps.libraryServed();
      return page;
    }
    if (url.pathname === '/' || url.pathname === '/dashboard') {
      return redirectTo(LIBRARY_PATH);
    }
    // Only the Library is kept as a whole page. Any other page opens inside it, from its data.
    if (deps.isAppPage(url.pathname)) {
      deps.openAfterLibrary(url.pathname + url.search + url.hash);
      return redirectTo(LIBRARY_PATH);
    }
    return null;
  }

  const wantsPage = (request: Request) =>
    request.headers.get('accept')?.includes('text/html') ?? false;

  async function getOffline(request: Request, url: URL): Promise<Response> {
    if (wantsPage(request)) {
      return (
        (await openPage(url)) ??
        // Someone asked for this page, so it is worth a try even while offline.
        deps.network(request).catch(() => Response.error())
      );
    }
    if (url.pathname === '/__manifest') return routeManifest();
    const dataPath = dataPagePath(url.pathname);
    if (dataPath !== undefined) {
      const local = await loadPageData(url, dataPath);
      if (local) return local;
      return networkOr(
        request,
        () => emptyPageData(url, dataPath) ?? Response.error(),
      );
    }
    const local = await stored(fileKey(url.pathname + url.search));
    if (local) return local;
    return networkOr(request, () =>
      url.pathname.startsWith('/api/') ? apiFailure() : Response.error(),
    );
  }

  async function getOpening(request: Request, url: URL) {
    if (wantsPage(request)) return openPage(url);
    if (url.pathname === '/__manifest') return routeManifest();
    const dataPath = dataPagePath(url.pathname);
    if (dataPath !== undefined) return loadPageData(url, dataPath);
    const path = url.pathname + url.search;
    const key = fileKey(path);
    // API answers have no second reading, so those are always the server's. Pictures are tagged
    // with their whole address, version included, and come from here: on a network that does not
    // answer, the page would never ask for them again.
    if (path.startsWith('/api/') && copy.tag(key) !== path) return null;
    return stored(key);
  }

  /** The server's page, but with edits it does not have yet. */
  async function getSending(request: Request, url: URL): Promise<Response> {
    // At once, and read again right after.
    const page = wantsPage(request) ? await openPage(url) : null;
    if (page) return page;
    const response = await deps.network(request);
    const dataPath = dataPagePath(url.pathname);
    const noteId = dataPath === undefined ? undefined : noteIdFrom(dataPath);
    if (noteId === undefined || response.status !== 200) return response;
    const body = await response.text();
    return pageData(withEdits(body, noteId) ?? body);
  }

  async function get(request: Request, url: URL): Promise<Response> {
    const mode = deps.mode();
    if (mode === 'offline') return getOffline(request, url);
    try {
      if (mode === 'sending') return await getSending(request, url);
      return (await getOpening(request, url)) ?? (await deps.network(request));
    } catch {
      return getOffline(request, url);
    }
  }

  /**
   * Puts a note edit in the outbox. The page is told "saved" only when the edit is on disk and
   * will also be shown when the note is opened again. Otherwise it keeps its "Not saved" notice.
   */
  async function keepNoteEdit(
    path: string,
    form: URLSearchParams,
    tried: readonly string[],
    from: string | undefined,
  ) {
    const owner = deps.author();
    const noteId = form.get('noteId') ?? '';
    const text = form.get('text') ?? '';
    const revision = Number(form.get('expectedRevision'));
    const threadId = await deps.threadOf(noteId, noteIdFrom(path));
    if (
      owner === undefined ||
      threadId === undefined ||
      noteId === '' ||
      text.length > NOTE_LIMIT ||
      !Number.isInteger(revision) ||
      revision < 1
    ) {
      return failedForm(OFFLINE_MESSAGE);
    }
    try {
      await outbox.putNote({
        owner,
        threadId,
        noteId,
        baseRevision: revision,
        text,
        attempted: [...tried, deps.hash(text)],
        from,
      });
    } catch {
      return failedForm(OFFLINE_MESSAGE);
    }
    deps.noteKept();
    // Online, the page reads the note from the server next, with this edit put into it.
    if (deps.mode() === 'offline') {
      const shown = await noteWithEdits(threadId);
      if (shown === null || !hasNote(shown, noteId)) {
        return failedForm(EDIT_KEPT_MESSAGE);
      }
    }
    const response = pageData(
      encodeActionData({ ok: true, note: { id: noteId, revision } }),
    );
    response.headers.set(KEPT_HEADER, '1');
    return response;
  }

  async function keepCapture(
    form: URLSearchParams,
    alreadyTried: boolean,
  ): Promise<Response> {
    const owner = deps.author();
    const id = form.get('idempotencyKey') ?? '';
    const value = (name: string) => form.get(name)?.trim() || undefined;
    const sourceUrl = value('sourceUrl');
    const highlight = form.get('kind') === 'highlight';
    // As the web app sends it. The server refuses a key it knows with any other content.
    const pastedText =
      value('pastedText') && !highlight
        ? (form.get('pastedText') ?? undefined)
        : value('pastedText');
    if (
      owner === undefined ||
      !CAPTURE_KEY.test(id) ||
      (highlight ? pastedText === undefined : sourceUrl === undefined)
    ) {
      return failedForm(OFFLINE_MESSAGE);
    }
    const bookmark = !highlight && form.has('saveForLater');
    const fields: Record<string, string | undefined> = highlight
      ? { kind: 'highlight', pastedText, sourceUrl, title: value('title') }
      : bookmark
        ? { sourceUrl, collectionId: value('collectionId') }
        : { sourceUrl, pastedText, collectionId: value('collectionId') };
    const body = Object.fromEntries(
      Object.entries(fields).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    try {
      await outbox.putCapture({
        id,
        owner,
        mode: bookmark ? 'bookmark' : 'note',
        body,
        spaceId: value('spaceId'),
        alreadyTried,
      });
    } catch {
      return failedForm(OFFLINE_MESSAGE);
    }
    // `kept` tells the page that this is good news. Older versions show `error`, and with a
    // success they would go to a note that is not there.
    return failedForm(CAPTURE_KEPT_MESSAGE, {
      kept: true,
      message: inWords(CAPTURE_KEPT_MESSAGE),
      sourceUrl: sourceUrl ?? '',
      captureKey: id,
    });
  }

  async function change(request: Request, url: URL): Promise<Response> {
    const path = dataPagePath(url.pathname);
    const isForm =
      path !== undefined &&
      request.method === 'POST' &&
      (request.headers.get('content-type') ?? '').startsWith(
        'application/x-www-form-urlencoded',
      );
    const sending = deps.mode() !== 'offline';
    if (!isForm) {
      if (sending) return deps.network(request);
      if (path !== undefined) return failedForm(OFFLINE_MESSAGE);
      if (!wantsPage(request)) return apiFailure();
      // The browser keeps the page it has when there is no content to replace it.
      deps.refused();
      return answer(null, 'text/html', 204);
    }
    // Read from a copy, so the request itself can still be passed on.
    const form = new URLSearchParams(await request.clone().text());
    const intent = form.get('intent');
    const tried = request.headers.get(TRIED_HEADER);
    if (intent === 'note') {
      return keepNoteEdit(
        path,
        form,
        tried?.split(',').filter(Boolean) ?? [],
        request.headers.get(FROM_HEADER) ?? undefined,
      );
    }
    if (sending) {
      // A capture has a key of its own, and nobody can sign out twice. Anything else might be
      // done a second time.
      return tried === null || intent === 'capture' || intent === 'signout'
        ? deps.network(request)
        : failedForm(UNCERTAIN_MESSAGE);
    }
    if (intent === 'capture') return keepCapture(form, tried !== null);
    if (intent === 'signout') {
      await deps.signOut();
      return answer(null, 'text/html', 204, {
        'x-remix-redirect': '/login',
        'x-remix-status': '302',
        'x-remix-reload-document': 'true',
      });
    }
    return failedForm(tried === null ? OFFLINE_MESSAGE : UNCERTAIN_MESSAGE);
  }

  /**
   * A note as it is kept here, with the user's own edits. For a page that has waited too long for
   * the server's answer. Undefined for any other address, and when there is none.
   */
  async function storedNote(url: URL): Promise<string | undefined> {
    const path = dataPagePath(url.pathname);
    if (path === undefined || noteIdFrom(path) === undefined) return undefined;
    // Its notes are not in there, only the Library around it.
    if (url.searchParams.get('_routes') === LIBRARY_ROUTE) return undefined;
    return (await loadPageData(url, path))?.text();
  }

  async function respond(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.origin !== deps.appOrigin) return deps.network(request);
    // Set by Electron, not by the page. Nobody but Notesploy's own pages may read the copy, or use
    // this way around the browser's checks. Opening a page is fine: the offline page does it.
    const initiator = (request as { initiatorOrigin?: string }).initiatorOrigin;
    if (initiator !== undefined && initiator !== deps.appOrigin) {
      return request.method === 'GET' && wantsPage(request)
        ? deps.network(request)
        : Response.error();
    }
    return request.method === 'GET' || request.method === 'HEAD'
      ? get(request, url)
      : change(request, url);
  }

  return Object.assign(respond, { storedNote });
}

export type Responder = ReturnType<typeof createResponder>;
