// What the preload adds to Notesploy's own pages: a second try for requests that fail when the
// connection drops, and system notifications. The channels are shared with main.ts.

import type { OpenNote } from './offline/open-notes';

export const CONNECTION_LOST_CHANNEL = 'notesploy:connection-lost';
export const NETWORK_CHANNEL = 'notesploy:network';
export const NOTE_SAVED_CHANNEL = 'notesploy:note-saved';
export const SAVE_REFUSED_CHANNEL = 'notesploy:save-refused';
export const KEEP_OPEN_NOTES_CHANNEL = 'notesploy:keep-open-notes';
export const NOTIFICATION_CHANNEL = 'notesploy:notification';
export const OFFLINE_STATUS_CHANNEL = 'notesploy:offline-status';
export const REVIEW_CHANGES_CHANNEL = 'notesploy:review-changes';
export const STORED_NOTE_CHANNEL = 'notesploy:stored-note';
export const REFRESH_PAGE_CHANNEL = 'notesploy:refresh-page';
export const SIGN_OUT_CHANNEL = 'notesploy:sign-out';

export interface SavedNote {
  /** Where the save was posted to. */
  pathname: string;
  noteId: string;
  text: string;
  revision: number;
}

export interface PageBridge {
  /**
   * A request got no answer from Notesploy. Resolves true when the same request will now be
   * answered on this computer. In doubt, the shell first finds out whether it is only this one.
   */
  requestFailed(inDoubt: boolean): Promise<boolean>;
  /**
   * The server is taking long to answer for a note that is being opened. Resolves to the note's
   * page data as it is kept on this computer, if it is.
   */
  storedNote(address: string): Promise<string | undefined>;
  /** What the page shows came from this computer, and the server has answered by now. */
  refresh(): void;
  /** The note has moved on. Resolves true when the same save will now be kept on this computer. */
  saveRefused(): Promise<boolean>;
  noteSaved(saved: SavedNote): void;
  /**
   * Page data has arrived while these notes are open in the editor. Resolves to the data to use
   * instead, if any of them has a newer version that the user has not seen (open-notes.ts).
   */
  keepOpenNotes(page: string, notes: OpenNote[]): Promise<string | undefined>;
  /** `path` is the page that a click on the notification opens. */
  notify(title: string, body: string, path?: string): void;
  /**
   * The user wants to sign out, which hides what has not been sent. Resolves to the answer for the
   * page when they stay after all, and to nothing when the sign-out may go on.
   */
  signOut(): Promise<string | undefined>;
}

/**
 * Runs inside the page, before its own scripts. It is sent there as text, so it must not use
 * anything from outside its own body.
 *
 * A request that fails when the connection drops would replace the whole page with an error, and
 * with it any text being typed. So the failure is reported first and the request made once more:
 * by then the shell answers it from the offline copy, or keeps the change to send it later. The
 * headers are explained in responder.ts.
 */
export function installPageBridge(bridge: PageBridge): void {
  // Then the shell asks Notesploy whether it is there. This request goes on meanwhile.
  const READ_TIMEOUT_MS = 2_000;
  // So much later, a note that is on this computer is shown from there.
  const STORED_NOTE_AFTER_MS = 1_000;
  const SAVE_TIMEOUT_MS = 15_000;
  const TRIED_HEADER = 'x-notesploy-tried';
  const FROM_HEADER = 'x-notesploy-from';
  const KEPT_HEADER = 'x-notesploy-kept';
  const NOTE_PAGE = /\/(?:t|threads)\/[^/]+\.data$/;
  const OPEN_EDITOR = '.rich-note-editor-content[contenteditable="true"]';
  const TEXTS_REMEMBERED = 5;
  // The editor saves when it closes, and only then does the page read the note again.
  const CLOSING_MS = 5_000;
  const LEAVING_MS = 1_000;
  const nativeFetch = window.fetch.bind(window);
  // For each note, the hashes of the last texts this page has sent, with the revision they were
  // based on. The page can be behind its own saves: one without an answer may still arrive, and a
  // newer revision may not have reached the page yet. The shell must then know that the text on
  // the server is the user's own. On a later revision that is over: the same text again is then
  // somebody's change.
  const sent = new Map<string, { hash: string; revision: number }[]>();
  // What this page has last saved of each note. `keptAt` is set while only this computer has it.
  // `over` is the text that the page had read by then: once it reads another, that one is newer.
  const saved = new Map<
    string,
    { text: string; revision: number; over?: string; keptAt?: number }
  >();
  let leaving = false;
  window.addEventListener('beforeunload', (event) => {
    // Not when our own scripts only ask the editor whether everything is saved.
    if (event.isTrusted) leaving = true;
  });

  async function hash(text: string): Promise<string> {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
  }

  interface Repeatable {
    isData: boolean;
    /** The data of a note's page. */
    isNotePage?: boolean;
    /** The address of a note that is not on screen yet. */
    opens?: string;
    /** A note edit or a capture: whatever goes wrong, the text must not be lost. */
    isSave: boolean;
    isSignOut?: boolean;
    timeout: number;
    signal: AbortSignal | null | undefined;
    send(tried?: string): Promise<Response>;
    /** What this saves, if it is a note edit. */
    note?: SavedNote;
    /** Earlier texts of that note, as TRIED_HEADER lists them. */
    earlier?: string;
  }

  // The page passes an address with options, or a finished Request. Undefined for anything that is
  // not a data request of the page, or cannot be sent twice, such as an upload.
  async function repeatable(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Repeatable | undefined> {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input), window.location.href);
    if (url.origin !== window.location.origin) return undefined;
    // The router asks for its routes the way it asks for a page's data.
    const isData =
      url.pathname.endsWith('.data') || url.pathname === '/__manifest';
    if (!isData && !/^\/(?:api|resources)\//.test(url.pathname)) {
      return undefined;
    }

    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const signal = init?.signal ?? request?.signal;
    // The hash of the version that a note edit began with.
    let from: string | undefined;
    // A Request can be used once, so every try gets its own.
    const send = (tried?: string) => {
      const again = request ? request.clone() : input;
      if (tried === undefined && from === undefined) {
        return nativeFetch(again, init);
      }
      const headers = new Headers(init?.headers ?? request?.headers);
      if (tried !== undefined) headers.set(TRIED_HEADER, tried);
      if (from !== undefined) headers.set(FROM_HEADER, from);
      return nativeFetch(again, { ...init, headers });
    };
    if (method === 'GET') {
      const timeout = isData ? READ_TIMEOUT_MS : 0;
      const isNotePage = NOTE_PAGE.test(url.pathname);
      // The data of a note that is already shown is never replaced by an older version.
      const shown = `${new URL(window.location.href).pathname}.data`;
      const opens =
        isNotePage && url.pathname !== shown
          ? url.pathname + url.search
          : undefined;
      return {
        isData,
        isNotePage,
        opens,
        isSave: false,
        timeout,
        signal,
        send,
      };
    }
    if (method !== 'POST' || !isData) return undefined;

    let form: URLSearchParams;
    if (init?.body instanceof URLSearchParams) {
      form = init.body;
    } else if (
      request &&
      !init?.body &&
      request.headers
        .get('content-type')
        ?.startsWith('application/x-www-form-urlencoded')
    ) {
      form = new URLSearchParams(await request.clone().text());
    } else {
      return undefined;
    }
    const noteId = form.get('noteId');
    const intent = form.get('intent');
    if (intent !== 'note' || !noteId) {
      return {
        isData,
        isSave: intent === 'capture',
        isSignOut: intent === 'signout',
        timeout: 0,
        signal,
        send,
      };
    }
    const text = form.get('text') ?? '';
    const revision = Number(form.get('expectedRevision'));
    // Not available on a plain http address, which only a development run can have.
    const own = crypto.subtle ? await hash(text) : '';
    const shown = shownNote(noteId);
    if (own && shown) from = await hash(shown.text);
    const before = (sent.get(noteId) ?? []).filter((one) => one.hash !== own);
    const all = own ? [...before, { hash: own, revision }] : before;
    sent.set(noteId, all.slice(-TEXTS_REMEMBERED));
    return {
      isData,
      isSave: true,
      // Only a note edit is safe to send again while the first try may still arrive.
      timeout: SAVE_TIMEOUT_MS,
      signal,
      send,
      note: {
        pathname: url.pathname,
        noteId,
        text,
        revision: revision + 1,
      },
      earlier: before
        .filter((one) => one.revision === revision)
        .map((one) => one.hash)
        .join(','),
    };
  }

  /** The latest version of a note that this page has read. */
  function readNote(noteId: string) {
    let latest: { text: string; revision: number } | undefined;
    const { __reactRouterDataRouter: router } = window as {
      __reactRouterDataRouter?: { state?: { loaderData?: object } };
    };
    for (const page of Object.values(router?.state?.loaderData ?? {})) {
      const notes: unknown = page?.thread?.notes;
      if (!Array.isArray(notes)) continue;
      const read = notes.find((note) => note?.id === noteId);
      if (typeof read?.text !== 'string') continue;
      if (!latest || read.revision > latest.revision) latest = read;
    }
    return latest;
  }

  // An editor saves once more when its note is left, and by then the router has forgotten the note.
  const lastShown = new Map<string, { text: string; revision: number }>();
  document.addEventListener(
    'beforeinput',
    ({ target }) => {
      const noteId =
        target instanceof Element &&
        target.closest('[data-note-id]')?.getAttribute('data-note-id');
      const shown = noteId ? shownNote(noteId) : undefined;
      if (noteId && shown) lastShown.set(noteId, shown);
    },
    true,
  );

  /** The version of a note that its editor began with, or that this page has saved since. */
  function shownNote(noteId: string) {
    const read = readNote(noteId);
    const own = saved.get(noteId);
    if (!read || !own) return read ?? own ?? lastShown.get(noteId);
    const isNewer =
      read.revision > own.revision ||
      // What is kept on this computer does not raise the revision, in another window either.
      (read.revision === own.revision && read.text !== own.over);
    return isNewer ? read : own;
  }

  function openNotes(): OpenNote[] {
    const ids = new Set<string | null | undefined>();
    const editor = document.querySelector(OPEN_EDITOR);
    ids.add(editor?.closest('[data-note-id]')?.getAttribute('data-note-id'));
    for (const [noteId, note] of saved) {
      if (note.keptAt === undefined) continue;
      if (Date.now() - note.keptAt < CLOSING_MS) ids.add(noteId);
      // Once is enough. After that the page may show what the server has.
      note.keptAt = undefined;
    }
    const open: OpenNote[] = [];
    for (const noteId of ids) {
      const shown = noteId && shownNote(noteId);
      if (!noteId || !shown) continue;
      const { text, revision } = shown;
      const own = (sent.get(noteId) ?? [])
        .filter((one) => one.revision === revision)
        .map((one) => one.hash);
      open.push({ noteId, text, revision, own });
    }
    return open;
  }

  /** Keeps an open editor on the revision it shows. Asked when the data is here, not before. */
  async function keepOpen(response: Response): Promise<Response> {
    if (response.status !== 200) return response;
    try {
      const page = await response.clone().text();
      const notes = openNotes();
      if (notes.length === 0) return response;
      const kept = await bridge.keepOpenNotes(page, notes);
      if (kept === undefined) return response;
      return new Response(kept, { status: 200, headers: response.headers });
    } catch {
      return response;
    }
  }

  interface Outcome {
    response?: Response;
    failure?: TypeError;
  }

  /** Neither a response nor a failure means that the time is up. */
  async function outcomeOf(
    request: Promise<Response>,
    timeout: number,
  ): Promise<Outcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = request.then(
      (response) => ({ response }),
      (error) => {
        // Aborted requests are not TypeErrors, and nobody waits for them.
        if (!(error instanceof TypeError)) throw error;
        return { failure: error };
      },
    );
    if (timeout === 0) return answer;
    const late = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => resolve({}), timeout);
    });
    return Promise.race([answer, late]).finally(() => clearTimeout(timer));
  }

  // React Router marks its own answers. A server error without the mark comes from something in
  // between, which means that Notesploy itself was not reached. For a save, so does a refusal.
  function isAnswer(kind: Repeatable, response: Response): boolean {
    return (
      !kind.isData ||
      response.headers.has('x-remix-response') ||
      response.status < (kind.isSave ? 400 : 500)
    );
  }

  window.fetch = async function fetch(input, init) {
    const kind = await repeatable(input, init);
    if (!kind) return nativeFetch(input, init);
    if (kind.isSignOut) {
      const stay = await bridge.signOut().catch(() => undefined);
      if (stay !== undefined) {
        const headers = {
          'content-type': 'text/x-script; charset=utf-8',
          'x-remix-response': 'yes',
        };
        return new Response(stay, { status: 200, headers });
      }
    }
    const response = await answerFor(kind);
    if (kind.isNotePage) return keepOpen(response);
    // Any other success is a way to the sign-in page.
    if (!kind.note || response.status !== 200) return response;
    const { noteId, text, revision } = kind.note;
    const over = readNote(noteId)?.text;
    if (response.headers.has(KEPT_HEADER)) {
      saved.set(noteId, {
        text,
        revision: revision - 1,
        over,
        keptAt: Date.now(),
      });
    } else {
      saved.set(noteId, { text, revision, over });
      bridge.noteSaved(kind.note);
    }
    return response;
  };

  /** Never resolves when the note is not on this computer: then everybody goes on waiting. */
  async function storedNote(address: string): Promise<Response> {
    await new Promise((resolve) => setTimeout(resolve, STORED_NOTE_AFTER_MS));
    const page = await bridge.storedNote(address).catch(() => undefined);
    if (page === undefined) return new Promise(() => {});
    return new Response(page, {
      status: 200,
      headers: {
        'content-type': 'text/x-script; charset=utf-8',
        'x-remix-response': 'yes',
      },
    });
  }

  /**
   * The page shows a note from this computer while the server is still being waited for. Whatever
   * comes of that, the page learns of it: from a new reading, or from the shell going offline.
   */
  async function settleLater(
    kind: Repeatable,
    first: Promise<Response>,
    lost: Promise<boolean>,
  ): Promise<void> {
    // The request may still fail later. Its result no longer matters.
    first.catch(() => {});
    if (await lost) return;
    const { response } = await outcomeOf(first, 0);
    if (response && isAnswer(kind, response)) bridge.refresh();
    else if (!leaving) await bridge.requestFailed(response !== undefined);
  }

  async function answerFor(kind: Repeatable): Promise<Response> {
    const { send, signal, note, earlier } = kind;
    const failed = (inDoubt: boolean) =>
      bridge.requestFailed(inDoubt).catch(() => false);
    const first = send(earlier || undefined);
    let outcome = await outcomeOf(first, kind.timeout);
    if (!outcome.response && !outcome.failure && !kind.isSave) {
      // Slow, or never coming. If only this page is slow, it gets all the time it needs.
      const arrived = first.then(
        () => false,
        () => false,
      );
      const lost = failed(true);
      const next = await Promise.race([
        lost.then((isLost) => isLost || arrived),
        arrived,
        ...(kind.opens === undefined ? [] : [storedNote(kind.opens)]),
      ]);
      if (next instanceof Response) {
        // Fails only when the page has given the request up.
        void settleLater(kind, first, lost).catch(() => {});
        return next;
      }
      if (next) {
        first.catch(() => {});
        return send(earlier ?? '');
      }
      outcome = await outcomeOf(first, 0);
    }

    const { response, failure } = outcome;
    if (response && isAnswer(kind, response)) {
      if (
        note &&
        response.status === 409 &&
        (await bridge.saveRefused().catch(() => false))
      ) {
        return send(earlier ?? '');
      }
      return response;
    }
    if (signal?.aborted) return first;
    if (leaving) {
      // The browser ends the requests of a page that is being left. That says nothing about the
      // connection, and the page is gone before this wait is over, unless the user stays.
      await new Promise((resolve) => setTimeout(resolve, LEAVING_MS));
      leaving = false;
    }
    // An error page in place of one page's data may be that page's own fault.
    if (await failed(response !== undefined && !kind.isSave)) {
      // The slow first try may still fail later. Its result no longer matters.
      first.catch(() => {});
      return send(earlier ?? '');
    }
    if (failure !== undefined) throw failure;
    return response ?? first;
  }

  /** The page says here where a click on its notification leads. */
  const hasPath = (options?: NotificationOptions) =>
    typeof options?.data?.path === 'string';

  function notify(title: string, options?: NotificationOptions): void {
    const text = [String(title), String(options?.body ?? '')] as const;
    if (hasPath(options)) bridge.notify(...text, options?.data.path);
    else bridge.notify(...text);
  }

  // Electron has no notifications from service workers, which is what the web app uses.
  const registration = window.ServiceWorkerRegistration?.prototype;
  if (registration) {
    registration.showNotification = function showNotification(title, options) {
      notify(title, options);
      return Promise.resolve();
    };
  }

  // One that says where a click leads is the shell's, too: it can bring its window to the front.
  const NativeNotification = window.Notification;
  if (NativeNotification) {
    window.Notification = new Proxy(NativeNotification, {
      construct(native, [title, options]: [string, NotificationOptions?]) {
        if (!hasPath(options) || native.permission !== 'granted') {
          return new native(title, options);
        }
        notify(title, options);
        // The page may listen to it or close it, as with any other.
        return Object.assign(new EventTarget(), {
          title: String(title),
          body: String(options?.body ?? ''),
          data: options?.data,
          close() {},
        });
      },
    });
  }
}

/** Checks what the page says it has saved. */
export function parseSavedNote(value: unknown): SavedNote | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { pathname, noteId, text, revision } = value as Record<string, unknown>;
  if (typeof pathname !== 'string' || typeof noteId !== 'string') {
    return undefined;
  }
  if (typeof text !== 'string' || !Number.isInteger(revision)) return undefined;
  return { pathname, noteId, text, revision: revision as number };
}

export interface NotificationRequest {
  title: string;
  body: string;
  /** Not checked yet: it may be any address inside Notesploy, or none at all. */
  path?: string;
}

const MAX_PATH_LENGTH = 512;

/** Checks a notification from the page and keeps it to a sensible length. */
export function parseNotification(
  value: unknown,
): NotificationRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { title, body, path } = value as Record<string, unknown>;
  if (typeof title !== 'string' || typeof body !== 'string') return undefined;
  if (title.trim() === '') return undefined;
  const request = { title: title.slice(0, 100), body: body.slice(0, 300) };
  const isPath =
    typeof path === 'string' &&
    path.length <= MAX_PATH_LENGTH &&
    /^\/(?![/\\])/.test(path);
  return isPath ? { ...request, path } : request;
}
