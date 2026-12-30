import { randomUUID } from 'node:crypto';
import {
  createAccount,
  mayRead,
  type AccountCheck,
  type CookieLike,
} from './account';
import {
  createCaptureResults,
  type CaptureAccess,
  type CaptureResult,
} from './capture-results';
import {
  createConnection,
  PATIENT_PROBE_MS,
  QUICK_PROBE_MS,
} from './connection';
import {
  dataPagePath,
  LIBRARY_DOCUMENT,
  noteIdFrom,
  noteKey,
} from './copy-keys';
import { createLocalCopy, type CopySummary } from './local-copy';
import {
  createOutbox,
  type Capture,
  type GivenUp,
  type NoteEdit,
  type OutboxItem,
} from './outbox';
import {
  createResponder,
  createThreadLookup,
  FROM_HEADER,
  TRIED_HEADER,
  type ResponderMode,
} from './responder';
import { findTitle } from './router-data';
import type { SealedFolder } from './sealed-folder';
import {
  CHECK_LIBRARY,
  createSender,
  type ApiAnswer,
  type ApiRequest,
  type Decision,
  type SenderAccount,
} from './sender';
import { createSync, type Download } from './sync';

// Ties the offline parts together. While Notesploy can be reached, the page talks to it directly
// and nothing here is in between. The responder is switched in when the app opens, when the
// connection is lost, and until changes made meanwhile have been sent.

export interface SessionLike {
  fetch(
    input: string | Request,
    init?: RequestInit & { bypassCustomProtocolHandlers?: boolean },
  ): Promise<Response>;
  protocol: {
    handle(
      scheme: string,
      handler: (request: Request) => Promise<Response>,
    ): void;
    unhandle(scheme: string): void;
    isProtocolHandled(scheme: string): boolean;
  };
  cookies: {
    get(filter: { url: string }): Promise<CookieLike[]>;
    remove(url: string, name: string): Promise<void>;
    flushStore(): Promise<void>;
    on(
      event: 'changed',
      listener: (
        event: unknown,
        cookie: CookieLike,
        cause: string,
        removed: boolean,
      ) => void,
    ): unknown;
  };
  clearCache(): Promise<void>;
}

export interface OfflineStatus {
  offline: boolean;
  /** Changes that will be sent on their own. */
  waiting: number;
  /** Changes that need a decision. */
  attention: number;
  /** The system's view of the network. With `offline`, it tells whose fault it is. */
  networkUp?: boolean;
  /** An update of the copy that the user asked for is running. */
  updating?: boolean;
  /**
   * When the next try is: while offline, the next time Notesploy is asked. Otherwise set if
   * everything that waits has been put off.
   */
  nextTryAt?: number;
  /** Set for a moment, when the last change that was waiting has reached the server. */
  allSent?: boolean;
  /**
   * Changes of the account that was signed in here, whose session has ended. They are sent once it
   * signs in again. Only this number is known without that.
   */
  signInToSend?: number;
}

export interface OfflineModeOptions {
  appOrigin: string;
  cookieName: string;
  session: SessionLike;
  /** Asks the network for a whole page, and hands a redirect back as it is. */
  requestPage(request: Request): Promise<Response>;
  openCopyFolder(): Promise<SealedFolder | null>;
  deleteCopyFolder(): Promise<void>;
  openOutboxFolder(): Promise<SealedFolder | null>;
  hash(text: string): string;
  /** The system's view. False is reliable, true is not. */
  isNetworkUp(): boolean;
  isAppPage(pathname: string): boolean;
  /** Whether someone may be looking at the app. */
  isInUse(): boolean;
  /**
   * Reloads the data of the open page. Resolves when it has it, or will get it by itself. After a
   * capture only a list can be out of date, and one the user has scrolled far into can wait.
   */
  refreshPages(after?: 'capture'): Promise<void>;
  /** Notesploy can be reached again. */
  onReachable(): void;
  /**
   * The open page came from the copy, and its frame (sidebar, settings) is out of date. Resolves
   * to whether it was loaded again. If not, this is called again later.
   */
  onFrameOutdated(): Promise<boolean>;
  /** The page asked for something that needs a connection, and stays as it is. */
  onRefused(): void;
  /** A page has saved a note edit on this computer. Other windows still show the text before it. */
  onNoteKept?(): void;
  onStatus(status: OfflineStatus): void;
  /** An update of the copy has ended, complete or not. */
  onSynced?(): void;
  /** The copy was deleted because the account signed out or changed. */
  onSignedOut(): void;
  /** It is known who is signed in now. */
  onSignedIn?(): void;
  /** Whether the user wants a copy. Without one, unsent changes are still kept. */
  keepCopy: boolean;
  log(message: string): void;
}

const REQUEST_TIMEOUT_MS = 45_000;
const SYNC_AFTER_START_MS = 4_000;
const SYNC_EVERY_MS = 10 * 60_000;
const SYNC_EVERY_UNUSED_MS = 60 * 60_000;
const SYNC_ON_FOCUS_MS = 5 * 60_000;
// Two "signed out" answers this far apart, before the session's own end, mean it was ended.
const SIGNED_OUT_RECHECK_MS = 35_000;
const SEND_ROUNDS = 5;
const RETRY_MS = 60_000;
// A page can have a save ready with the revision from before the last one was sent. For this long
// after an edit was kept or sent, saves still go through the outbox, which knows the difference.
const STEP_ASIDE_AFTER_MS = 3_000;
// Autosave can fire every second while someone types.
const NOTE_REFRESH_MS = 1_000;
// The copy has the text of a saved note at once. This is for everything else on its page.
const NOTE_REFRESH_AGAIN_MS = 15_000;
// How far the clock of this computer may be behind the server's.
const CLOCKS_DIFFER_MS = 10 * 60_000;
const SYNC_AFTER_CHANGE_MS = 20_000;
const SYNC_AFTER_SETTINGS_MS = 1_000;
// The page hears about the network before the system tells the main process. Its word counts for
// this long, and no longer: a page that is closed does not hear anything any more.
const TRUST_PAGE_MS = 5_000;
// Until the app can open without a connection, a run that failed is not left for long.
const SYNC_UNTIL_USABLE_MS = 60_000;
// More than there can be windows that are loading at the same time.
const PENDING_PATHS = 10;
// Somebody has pressed the shortcut for quick capture and waits for its window.
const ACCESS_WITHIN_MS = 2_000;
// A decision is answered when the open page shows it, but not later than this.
const SHOW_WITHIN_MS = 1_000;
// How long after somebody has chosen to sign out the end of the session is their own doing.
const SIGN_OUT_TAKES_MS = 60_000;

type Mode = 'online' | ResponderMode;

/** Runs a job one at a time. Asked for again while it runs, it runs once more after that. */
function oneAtATime(job: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let again = false;
  async function run() {
    try {
      do {
        again = false;
        await job();
      } while (again);
    } finally {
      running = undefined;
    }
  }
  return () => {
    again = true;
    return (running ??= run());
  };
}

/** Waits for something, but not for ever. It goes on by itself. */
const atMost = (ms: number, job: Promise<unknown>): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    job.then(done, done);
  });

export function createOfflineMode(options: OfflineModeOptions) {
  const { appOrigin, session, hash, log } = options;
  const scheme = new URL(appOrigin).protocol.slice(0, -1);
  const now = () => Date.now();

  let mode: Mode = 'online';
  // Whose copy may be shown and whose changes are kept. Undefined while that is not certain.
  let reader: string | undefined;
  // Raised whenever the session cookie changes, so older work for another sign-in stops.
  let signIn = 0;
  // Pages to open once the Library has loaded, the latest last. Several windows can be loading.
  let pendingPaths: string[] = [];
  let openedFrame: string | undefined;
  // The same for a Library that was served from the copy and is not on screen yet.
  let servedFrame: string | undefined;
  let lastSync = 0;
  let keepCopy = options.keepCopy;
  // The page changed something while a sync was running.
  let changedMeanwhile = false;
  let syncing: Promise<boolean> | undefined;
  // What the pages show may be out of date: it came from the copy, or our own saves changed it.
  let pagesAreOld = false;
  const noteTimers = new Map<string, NodeJS.Timeout>();
  let syncTimer: NodeJS.Timeout | undefined;
  let sendTimer: NodeJS.Timeout | undefined;
  let sendAt = Infinity;
  let holdUntil = 0;
  let holdTimer: NodeJS.Timeout | undefined;
  let checkTimer: NodeJS.Timeout | undefined;
  let lastStatus = '';
  let networkUpInPage: boolean | undefined;
  let networkTimer: NodeJS.Timeout | undefined;
  // Items that leave the outbox at this moment because the server has them.
  let delivering = 0;
  // How many passes are sending something at the moment.
  let sending = 0;
  // The user has asked for an update of the copy, and it is not finished.
  let updating = false;
  // Whose session has ended without their doing. Their changes wait for a new one.
  let signedOutOwner: string | undefined;
  let signOutWantedAt = -Infinity;

  const isNetworkUp = () => networkUpInPage ?? options.isNetworkUp();

  const direct = { bypassCustomProtocolHandlers: true } as const;

  const copy = createLocalCopy({
    origin: appOrigin,
    openFolder: async () =>
      keepCopy
        ? options.openCopyFolder().catch((error: Error) => {
            log(`Could not open the offline copy: ${error.message}`);
            return null;
          })
        : null,
    deleteFolder: options.deleteCopyFolder,
  });
  const outbox = createOutbox({
    openFolder: options.openOutboxFolder,
    hash,
    now,
    onChange: () => {
      results.changed();
      reportStatus();
    },
  });
  const results = createCaptureResults({
    outbox,
    onChange: () => reportStatus(),
  });

  async function getSession(
    cookies: string,
    limitMs: number,
    signal?: AbortSignal,
  ) {
    const limit = AbortSignal.timeout(limitMs);
    const response = await session.fetch(`${appOrigin}/api/auth/get-session`, {
      ...direct,
      headers: {
        Accept: 'application/json',
        ...(cookies ? { Cookie: cookies } : {}),
      },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
    return { status: response.status, body: await response.text() };
  }

  /** Signed in or not. A page from somewhere else, such as a hotel's sign-in page, is not JSON. */
  const isOwnAnswer = (code: number, body: string) =>
    code === 200 && (body === 'null' || body.startsWith('{'));

  const account = createAccount({
    cookieName: options.cookieName,
    getCookies: () => session.cookies.get({ url: `${appOrigin}/` }),
    getSession: (cookies) =>
      // While the app opens, the pages on screen wait for this.
      getSession(
        cookies,
        mode === 'opening' ? QUICK_PROBE_MS : PATIENT_PROBE_MS,
      ).catch((error: Error) => {
        // No answer in time says as much about the connection as a failed page request.
        connection.lost();
        throw error;
      }),
    hash,
    now,
  });

  async function request(details: ApiRequest): Promise<ApiAnswer> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Cookie: details.cookies,
    };
    if (details.method !== 'GET') {
      // The web app accepts changes only from its own origin.
      headers.Origin = appOrigin;
      headers['Content-Type'] = 'application/json';
    }
    if (details.idempotencyKey !== undefined) {
      headers['Idempotency-Key'] = details.idempotencyKey;
    }
    const response = await session.fetch(appOrigin + details.path, {
      ...direct,
      method: details.method,
      headers,
      body:
        details.body === undefined ? undefined : JSON.stringify(details.body),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
    const retryAfter = Number(response.headers.get('retry-after'));
    return {
      status: response.status,
      data,
      retryAfterMs: retryAfter > 0 ? retryAfter * 1000 : undefined,
    };
  }

  const sync = createSync({
    copy,
    hash,
    now,
    async download(path, cookies): Promise<Download> {
      const response = await session.fetch(appOrigin + path, {
        ...direct,
        headers: {
          // A page request is told apart from data by what it accepts.
          Accept: path === '/library' ? 'text/html' : '*/*',
          Cookie: cookies,
        },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return {
        status: response.status,
        type:
          response.headers.get('content-type') ?? 'application/octet-stream',
        body: Buffer.from(await response.arrayBuffer()),
        headers: Object.fromEntries(response.headers),
      };
    },
  });

  async function deliver(leaving: () => Promise<void>): Promise<void> {
    delivering++;
    await leaving().finally(() => delivering--);
  }

  // What the pages of this app have saved last, as hashes. Another window may still show older text.
  const savedByPages = new Map<string, string>();
  const sender = createSender({
    outbox: {
      ...outbox,
      // The window of a capture says itself that it is saved.
      remove: (id) =>
        results.isFollowed(id)
          ? outbox.remove(id)
          : deliver(() => outbox.remove(id)),
      noteSaved: (...saved) => deliver(() => outbox.noteSaved(...saved)),
    },
    request,
    noteSaved: sync.noteSaved,
    captureSaved: results.saved,
    titleOf: titleInCopy,
    isFromHere: (noteId, textHash) =>
      savedByPages.get(noteId) === textHash ||
      outbox.ownSave(noteId)?.hash === textHash,
    hash,
    now,
  });

  async function titleInCopy(threadId: string): Promise<string | undefined> {
    if (reader === undefined) return undefined;
    const page = await copy.read(noteKey(threadId));
    return page ? findTitle(page.body.toString('utf8')) : undefined;
  }

  const connection = createConnection({
    async probe(limitMs, signal) {
      // Any real answer from Notesploy counts.
      const { status, body } = await getSession('', limitMs, signal);
      return isOwnAnswer(status, body);
    },
    onChange(online) {
      log(online ? 'Notesploy can be reached again.' : 'Working offline.');
      settleMode();
      if (!online) return;
      pagesAreOld = true;
      void sendNotes();
      options.onReachable();
    },
    onRetryPlanned: () => reportStatus(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    random: Math.random,
    now,
  });

  async function network(original: Request): Promise<Response> {
    const ours = new URL(original.url).origin === appOrigin;
    const changes = original.method !== 'GET' && original.method !== 'HEAD';
    let forwarded = original;
    if (ours && (changes || original.headers.has(TRIED_HEADER))) {
      const headers = new Headers(original.headers);
      headers.delete(TRIED_HEADER);
      headers.delete(FROM_HEADER);
      if (changes) headers.set('Origin', appOrigin);
      forwarded = new Request(original, { headers });
    }
    const isPage =
      ours && (original.headers.get('accept')?.includes('text/html') ?? false);
    try {
      const response = await (isPage
        ? options.requestPage(forwarded)
        : session.fetch(forwarded, direct));
      // Something got through: find out now whether everything does.
      if (ours) void connection.check();
      return response;
    } catch (error) {
      if (ours && !original.signal.aborted) connection.lost();
      throw error;
    }
  }

  const threadOf = createThreadLookup({ copy, outbox, reader: () => reader });

  const respond = createResponder({
    appOrigin,
    copy,
    outbox,
    mode: () => (mode === 'online' ? 'sending' : mode),
    reader: () => reader,
    author: () => reader,
    network,
    mayStillBeOnline: () =>
      !connection.isConfirmedOffline() && options.isNetworkUp(),
    isNetworkUp,
    async unreachable() {
      await connection.check();
      if (connection.isOnline()) await new Promise(() => {});
    },
    openAfterLibrary: (path) => {
      pendingPaths = [...pendingPaths, path].slice(-PENDING_PATHS);
    },
    libraryServed: () => {
      servedFrame = copy.tag(LIBRARY_DOCUMENT);
    },
    isAppPage: options.isAppPage,
    signOut: async () => {
      signOutWantedAt = now();
      await forget();
      await session.cookies.remove(`${appOrigin}/`, options.cookieName);
      await session.cookies.flushStore();
    },
    noteKept() {
      options.onNoteKept?.();
      hold();
      if (!connection.isOnline()) return;
      settleMode();
      void sendNotes();
    },
    refused: options.onRefused,
    threadOf,
    hash,
  });

  function setMode(next: Mode): void {
    mode = next;
    const installed = session.protocol.isProtocolHandled(scheme);
    if (next !== 'online' && !installed) {
      session.protocol.handle(scheme, (incoming) =>
        respond(incoming).catch(() => Response.error()),
      );
    } else if (next === 'online' && installed) {
      session.protocol.unhandle(scheme);
    }
    reportStatus();
  }

  /** While note edits are waiting, the page's own saves go through the outbox too, in order. */
  function settleMode(): void {
    clearTimeout(holdTimer);
    if (!connection.isOnline()) {
      setMode('offline');
      return;
    }
    const holdFor = reader === undefined ? 0 : holdUntil - now();
    if (holdFor > 0) holdTimer = setTimeout(settleMode, holdFor);
    setMode(holdFor > 0 || hasWaiting('note') ? 'sending' : 'online');
  }

  function hold(): void {
    holdUntil = now() + STEP_ASIDE_AFTER_MS;
  }

  function items(): readonly OutboxItem[] {
    return reader === undefined ? [] : outbox.items(reader);
  }

  function status(): OfflineStatus {
    // The window of a capture still says itself what becomes of it.
    const all = items().filter(({ id }) => !results.isFollowed(id));
    const waiting = all.filter((item) => item.state === 'waiting').length;
    const isOffline = mode === 'offline';
    return {
      offline: isOffline,
      waiting,
      attention: all.length - waiting,
      updating: updating || undefined,
      ...(isOffline
        ? { networkUp: isNetworkUp(), nextTryAt: connection.nextTryAt() }
        : { nextTryAt: waiting > 0 ? nextTryAt() : undefined }),
      signInToSend:
        reader === undefined && signedOutOwner !== undefined
          ? outbox.items(signedOutOwner).length || undefined
          : undefined,
      ...(delivering > 0 &&
        !isOffline &&
        reader !== undefined &&
        all.length === 0 && { allSent: true }),
    };
  }

  function nextTryAt(): number | undefined {
    const due = reader === undefined ? undefined : sender.nextTry(reader);
    if (due !== undefined) return due;
    // The sign-in could not be checked, for example, so nothing was even tried.
    const waitsForTimer = sending === 0 && sendTimer !== undefined;
    return waitsForTimer && sendAt > now() ? sendAt : undefined;
  }

  function reportStatus(): void {
    const current = status();
    const text = JSON.stringify(current);
    if (text === lastStatus) return;
    lastStatus = text;
    options.onStatus(current);
  }

  const hasWaiting = (kind: OutboxItem['kind']) =>
    items().some((item) => item.kind === kind && item.state === 'waiting');

  /** Deletes the copy. Unsent changes stay, encrypted and hidden, until their owner is back. */
  async function forget(): Promise<void> {
    const isWanted = now() - signOutWantedAt < SIGN_OUT_TAKES_MS;
    signOutWantedAt = -Infinity;
    signedOutOwner = isWanted
      ? undefined
      : (reader ?? copy.owner()?.id ?? signedOutOwner);
    reader = undefined;
    pendingPaths = [];
    openedFrame = undefined;
    settleMode();
    await copy.clear();
    await session.clearCache().catch(() => {});
    options.onSignedOut();
  }

  /** Takes in what the server said about the sign-in. */
  async function apply(check: AccountCheck): Promise<void> {
    if (check.kind === 'unknown') return;
    const started = signIn;
    // Another program may have been in the way when the app started.
    await copy.open().catch(() => {});
    await outbox.open().catch(() => {});
    // The key store may have waited for the user, who has signed in as someone else meanwhile.
    if (started !== signIn) return;
    const owner = copy.owner();
    if (check.kind === 'signed-in') {
      if (owner && owner.id !== check.owner.id) await forget();
      await copy.setOwner(check.owner);
      if (started !== signIn) return;
      const isNew = reader === undefined;
      reader = check.owner.id;
      signedOutOwner = undefined;
      reportStatus();
      if (isNew) options.onSignedIn?.();
      return;
    }
    signedOutOwner = owner?.id ?? signedOutOwner;
    reader = undefined;
    settleMode();
    if (!owner) return;
    const { endedAt } = owner;
    // A session that ran out keeps its copy for the next sign-in. One that was ended does not.
    if (
      endedAt === undefined &&
      now() >= owner.sessionExpiresAt - CLOCKS_DIFFER_MS
    ) {
      return;
    }
    if (
      endedAt !== undefined &&
      now() - endedAt >= SIGNED_OUT_RECHECK_MS - 5_000
    ) {
      await forget();
      return;
    }
    clearTimeout(checkTimer);
    checkTimer = setTimeout(
      () => void identify().catch(() => {}),
      SIGNED_OUT_RECHECK_MS,
    );
    // On disk, so the notes stay hidden even if the app is closed before the second answer.
    if (endedAt === undefined)
      await copy.setOwner({ ...owner, endedAt: now() });
  }

  async function identify(): Promise<AccountCheck> {
    const started = signIn;
    const check = await account.check();
    if (started !== signIn) return { kind: 'unknown' };
    await apply(check);
    return started === signIn ? check : { kind: 'unknown' };
  }

  async function refreshOldPages(): Promise<void> {
    if (!pagesAreOld) return;
    pagesAreOld = false;
    await options.refreshPages();
  }

  /** One pass at a time, during which the status says that something is being sent. */
  const passOf = (job: () => Promise<void>) =>
    oneAtATime(async () => {
      sending++;
      reportStatus();
      try {
        await job();
      } finally {
        sending--;
        reportStatus();
      }
    });

  /**
   * Sends note edits and gives open pages the new versions, round after round. Steps aside when
   * none is left. Until then the page's saves must keep going through the outbox, in order.
   */
  const sendNotes = passOf(async () => {
    if (!connection.isOnline()) return;
    try {
      // Right after the start, the copy answers until the server has. Requests of the page that
      // hang in a dead network would never be made again.
      if (mode !== 'opening') settleMode();
      const check = await identify();
      settleMode();
      if (!connection.isOnline()) return;
      if (check.kind !== 'signed-in') {
        // A signed-out page finds out by itself and shows the sign-in page.
        await refreshOldPages();
        settleMode();
        if (check.kind === 'unknown') sendLater(RETRY_MS);
        return;
      }
      await sendNoteRounds(check.owner.id, check.cookies);
      if (!connection.isOnline()) return;
      settleMode();
      void sendCaptures();
      scheduleSync(SYNC_AFTER_START_MS);
    } catch (error) {
      log(`Could not finish reconnecting: ${(error as Error).message}`);
      settleMode();
      if (hasWaiting('note')) sendLater(RETRY_MS);
    }
  });

  async function sendNoteRounds(id: string, cookies: string): Promise<void> {
    for (let round = 0; round < SEND_ROUNDS; round++) {
      const sent = items().filter(
        (item) => item.kind === 'note' && item.state === 'waiting',
      );
      const stopped =
        sent.length > 0 ? await sender.send(id, cookies, 'note') : undefined;
      if (stopped?.why === 'offline') {
        connection.lost();
        return;
      }
      const done = sent.filter((item) => outbox.get(item.id) === undefined);
      for (const { threadId } of done as NoteEdit[]) {
        await sync.refreshNote(threadId, cookies).catch(() => {});
      }
      pagesAreOld ||= done.length > 0;
      await refreshOldPages();
      if (done.length > 0) hold();
      if (!connection.isOnline() || !hasWaiting('note')) return;
      if (stopped) {
        sendLater(stopped.why === 'later' ? stopped.afterMs : RETRY_MS);
        return;
      }
      // Something was typed while this round was going on.
    }
    sendLater(RETRY_MS);
  }

  const sendCaptures = passOf(async () => {
    const expected = results.ids();
    try {
      if (!connection.isOnline() || !hasWaiting('capture')) return;
      const check = await identify();
      if (check.kind === 'unknown') sendLater(RETRY_MS);
      if (check.kind !== 'signed-in') return;
      const before = items().length;
      const { owner, cookies } = check;
      const stopped = await sender.send(owner.id, cookies, 'capture');
      if (stopped?.why === 'offline') connection.lost();
      if (stopped?.why === 'later') sendLater(stopped.afterMs);
      if (stopped?.why === 'sign-in') sendLater(RETRY_MS);
      results.passEnded(expected);
      if (items().length < before && connection.isOnline()) {
        // Not awaited: the next capture may already be on its way, and somebody watches it.
        void options.refreshPages('capture').catch(() => {});
        scheduleSync(SYNC_AFTER_CHANGE_MS);
      }
    } catch (error) {
      log(`Could not send what was waiting: ${(error as Error).message}`);
      sendLater(RETRY_MS);
    } finally {
      results.passEnded(expected);
    }
  });

  function sendWaiting(): void {
    if (hasWaiting('note')) void sendNotes();
    if (hasWaiting('capture')) void sendCaptures();
  }

  /** The earliest of several requests counts: a pass sends everything that is due by then. */
  function sendLater(afterMs: number): void {
    const at = now() + afterMs;
    if (sendTimer !== undefined && at >= sendAt) return;
    clearTimeout(sendTimer);
    sendAt = at;
    sendTimer = setTimeout(() => {
      sendTimer = undefined;
      // Otherwise it starts by itself when the connection is back.
      if (!connection.isOnline()) return;
      if (reader === undefined) void start();
      else sendWaiting();
    }, afterMs);
  }

  /** Sends what waits, put off or not. Resolves to whether nothing is left after that time. */
  async function tryNow(withinMs: number): Promise<boolean> {
    if (reader !== undefined && connection.isOnline()) {
      await sender.makeDue(reader);
      clearTimeout(sendTimer);
      sendTimer = undefined;
      const passes = [
        ...(hasWaiting('note') ? [sendNotes()] : []),
        ...(hasWaiting('capture') ? [sendCaptures()] : []),
      ];
      await atMost(withinMs, Promise.all(passes));
    }
    // Without a sign-in nothing counts as waiting, and nothing has been sent either.
    return reader !== undefined && status().waiting === 0;
  }

  /** The user has chosen between two versions of a note (see sender.ts). */
  async function decide(
    carryOut: (account: SenderAccount) => Promise<Decision>,
  ): Promise<Decision> {
    // Known already. Asking again could take a while.
    if (!connection.isOnline()) return 'unreachable';
    const check = await identify();
    if (check.kind === 'signed-out') return 'sign-in';
    if (check.kind === 'unknown') {
      return connection.isOnline() ? 'later' : 'unreachable';
    }
    const { owner, cookies } = check;
    const result = await carryOut({ owner: owner.id, cookies });
    if (result === 'unreachable') connection.lost();
    if (result === 'done') {
      await atMost(SHOW_WITHIN_MS, options.refreshPages());
    }
    return result;
  }

  /** Finds out who is signed in, then goes on with what is waiting for them. */
  async function start(): Promise<void> {
    const check = await identify().catch(() => ({ kind: 'unknown' as const }));
    if (check.kind === 'unknown') sendLater(RETRY_MS);
    if (check.kind !== 'signed-in') return;
    sendWaiting();
    scheduleSync(SYNC_AFTER_START_MS);
  }

  function scheduleSync(delay: number): void {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => void syncNow(), delay);
  }

  /** Brings the copy up to date. Resolves true when it is complete. */
  function syncNow(): Promise<boolean> {
    syncing ??= (async () => {
      if (!connection.isOnline() || mode === 'opening') return false;
      const check = await identify();
      if (check.kind !== 'signed-in') return false;
      const started = signIn;
      // With a timer set, whatever is waiting has its time already.
      if (sendTimer === undefined) sendWaiting();
      if (!copy.isOpen()) return false;
      const complete = await sync
        .run(
          { id: check.owner.id, cookies: check.cookies },
          () => started === signIn && connection.isOnline(),
          options.isInUse(),
        )
        .finally(() => (lastSync = now()));
      const frame = copy.tag(LIBRARY_DOCUMENT);
      if (openedFrame !== undefined && frame !== openedFrame) {
        const outdated = openedFrame;
        const reloaded = await options.onFrameOutdated();
        // The page that replaces it sets a new one.
        if (reloaded && openedFrame === outdated) openedFrame = undefined;
      }
      return complete;
    })()
      .catch((error: Error) => {
        // Often just a dropped connection. The page notices by itself; the next run goes on.
        log(`The offline copy was not updated: ${error.message}`);
        return false;
      })
      .finally(() => {
        syncing = undefined;
        const usable =
          reader === undefined || !copy.isOpen() || copy.has(LIBRARY_DOCUMENT);
        scheduleSync(
          changedMeanwhile
            ? SYNC_AFTER_CHANGE_MS
            : !usable
              ? SYNC_UNTIL_USABLE_MS
              : options.isInUse()
                ? SYNC_EVERY_MS
                : SYNC_EVERY_UNUSED_MS,
        );
        changedMeanwhile = false;
        options.onSynced?.();
      });
    return syncing;
  }

  /** Stores a note again soon after it was opened or saved, in case the connection drops next. */
  function refreshNoteSoon(noteId: string): void {
    const isStored = copy.has(noteKey(noteId));
    clearTimeout(noteTimers.get(noteId));
    noteTimers.set(
      noteId,
      setTimeout(
        () => {
          noteTimers.delete(noteId);
          if (!connection.isOnline() || !copy.isOpen()) return;
          const started = signIn;
          void account
            .check()
            .then((check) => {
              if (check.kind !== 'signed-in' || check.owner.id !== reader)
                return;
              if (started !== signIn) return;
              return sync.refreshNote(noteId, check.cookies);
            })
            .catch(() => {});
        },
        isStored ? NOTE_REFRESH_AGAIN_MS : NOTE_REFRESH_MS,
      ),
    );
  }

  function canCapture(): boolean {
    // Perhaps another program was only in the way when the app started.
    if (!outbox.canStore()) void outbox.open().catch(() => {});
    return reader !== undefined && outbox.canStore();
  }

  session.cookies.on('changed', (_event, cookie, cause, removed) => {
    if (cookie.name !== options.cookieName) return;
    // The first half of a replacement. The new cookie follows.
    if (removed && cause === 'overwrite') return;
    signIn++;
    if (!removed) {
      // Shown to nobody until the server has said whose sign-in this is.
      reader = undefined;
      reportStatus();
      if (connection.isOnline()) void start();
      return;
    }
    // It ran out by itself: the copy waits for the next sign-in.
    if (cause === 'expired' || cause === 'evicted') return;
    void account.cookieHash().then(async (current) => {
      if (current === null) await forget();
    });
  });

  return {
    /** Opens what is on disk. Call once, before the first window. */
    async open(): Promise<void> {
      // Either may fail on its own; the app works without them.
      await Promise.all(
        [copy.open(), outbox.open()].map((opening) =>
          opening.catch((error: Error) => {
            log(
              `Could not open what is kept on this computer: ${error.message}`,
            );
          }),
        ),
      );
      const owner = copy.owner();
      if (mayRead(owner, await account.cookieHash(), now())) reader = owner?.id;
      reportStatus();
    },

    /** Whether the app can open from the copy. If so, the next page load does. */
    openFromCopy(): boolean {
      if (reader === undefined || !copy.has(LIBRARY_DOCUMENT)) return false;
      openedFrame = copy.tag(LIBRARY_DOCUMENT);
      pagesAreOld = true;
      if (!options.isNetworkUp()) connection.lost();
      if (connection.isOnline()) setMode('opening');
      return true;
    },

    /**
     * The first page is on screen (or failed): go on with the network from here. Only the frame of
     * the main window is watched (onFrameOutdated).
     */
    opened(isMainWindow = true): void {
      // Where the page came from counts, not what the mode has become while it was loading.
      const served = servedFrame;
      servedFrame = undefined;
      if (mode === 'offline') return;
      if (!isMainWindow) {
        if (served === undefined) return;
        pagesAreOld = true;
        void sendNotes();
        return;
      }
      if (served !== undefined) {
        openedFrame = served;
        pagesAreOld = true;
      } else if (mode === 'online') {
        // This page came from the network, so it is up to date.
        openedFrame = undefined;
      }
      if (served !== undefined || mode !== 'online') {
        void sendNotes();
      } else if (reader === undefined) {
        void start();
      } else {
        sendWaiting();
        scheduleSync(SYNC_AFTER_START_MS);
      }
    },

    /** A page asks for the copy once more, after its frame has been updated. */
    reopenFromCopy(): boolean {
      if (mode !== 'online' || !copy.has(LIBRARY_DOCUMENT)) return false;
      openedFrame = copy.tag(LIBRARY_DOCUMENT);
      pagesAreOld = true;
      setMode('opening');
      return true;
    },

    /** The connection is gone: the copy answers from now on. */
    connectionLost(): void {
      connection.lost();
    },

    /** The page has heard from the system whether there is a network. */
    networkChanged(up: boolean): void {
      networkUpInPage = up;
      clearTimeout(networkTimer);
      networkTimer = setTimeout(() => {
        networkUpInPage = undefined;
        reportStatus();
      }, TRUST_PAGE_MS);
      if (up) void connection.hint();
      else connection.lost();
      reportStatus();
    },

    /** Asks Notesploy once whether it is there. 'server' is an error of its own. */
    async reach(): Promise<'yes' | 'server' | 'no'> {
      const { status: code, body } = await getSession('', PATIENT_PROBE_MS);
      if (isOwnAnswer(code, body)) return 'yes';
      return code >= 500 ? 'server' : 'no';
    },

    /** A note's page data as it is kept here, for a page that has waited long enough. */
    async storedNote(address: string): Promise<string | undefined> {
      const url = URL.parse(address, appOrigin);
      return url?.origin === appOrigin ? respond.storedNote(url) : undefined;
    },

    /**
     * A request from the page failed. Resolves to whether it can be asked again, because the copy
     * answers now. In doubt, Notesploy is asked first: it may be the fault of that one page.
     */
    async requestFailed(inDoubt: boolean): Promise<boolean> {
      if (inDoubt) await connection.doubt();
      else connection.lost();
      if (connection.isOnline()) return false;
      // Notesploy may answer again before the page repeats the request. The outbox and the check
      // for forms that were sent once must still be in the way then.
      hold();
      return true;
    },

    /**
     * The server refused a note save, because the note has moved on. The page may just not have
     * seen our own last save yet. The outbox knows the difference, and keeps both versions when it
     * is a real conflict. Resolves to whether the same save goes there now.
     */
    takeRefusedSave(): boolean {
      if (reader === undefined || !outbox.canStore()) return false;
      hold();
      settleMode();
      return mode !== 'online';
    },

    /** Whether a save that the server refuses for its revision can be kept here. */
    canKeepEdits: () => reader !== undefined && outbox.canStore(),

    /** The server has saved a note for the page. The copy gets the same text at once. */
    async noteSavedByPage(
      pathname: string,
      noteId: string,
      saved: { text: string; revision: number },
    ): Promise<void> {
      savedByPages.set(noteId, hash(saved.text));
      const named = noteIdFrom(dataPagePath(pathname) ?? pathname);
      const threadId = await threadOf(noteId, named);
      if (threadId !== undefined) await sync.noteSaved(threadId, noteId, saved);
    },

    /** The page changed something on the server itself, with a request to this path. */
    pageChanged(pathname: string): void {
      const noteId = noteIdFrom(dataPagePath(pathname) ?? pathname);
      if (noteId !== undefined) {
        refreshNoteSoon(noteId);
        return;
      }
      sync.pagesChanged();
      if (syncing) changedMeanwhile = true;
      else {
        // The next start shows the theme and the like before it has asked anyone.
        const isSetting = pathname.startsWith('/api/account/');
        scheduleSync(isSetting ? SYNC_AFTER_SETTINGS_MS : SYNC_AFTER_CHANGE_MS);
      }
    },

    /** Whether requests from the page are answered here at the moment. */
    isAnswering: () => mode !== 'online',

    /** The system reports a network again, or the computer woke up. */
    checkConnection(): void {
      void connection.hint();
    },

    /** Whether a page that failed to load can be shown from the copy instead. */
    canShowPages: () => reader !== undefined && copy.has(LIBRARY_DOCUMENT),

    /**
     * The page to open inside a window now that the Library has loaded in it. `asked` are the
     * addresses this window has asked for; without them, it is the latest of all.
     */
    takePendingPath(asked?: readonly string[]): string | undefined {
      const isAsked = (path: string) =>
        asked === undefined || asked.includes(path.split('#')[0]);
      const path = pendingPaths.findLast(isAsked);
      pendingPaths = pendingPaths.filter((one) => !isAsked(one));
      return path;
    },

    /** Notes opened here stay in the copy, however old they are. */
    pageOpened(pathname: string): void {
      const noteId = noteIdFrom(pathname);
      if (noteId === undefined || reader === undefined) return;
      copy.rememberOpened(noteId);
      if (!copy.has(noteKey(noteId))) refreshNoteSoon(noteId);
    },

    focused(): void {
      void connection.hint();
      if (mode === 'online' && now() - lastSync > SYNC_ON_FOCUS_MS) {
        scheduleSync(1_000);
      }
    },

    canCapture,

    /** What quick capture shows. Asks who is signed in if that is not known, but not for long. */
    async captureAccess(): Promise<CaptureAccess> {
      await outbox.open().catch(() => {});
      if (canCapture()) return 'form';
      if ((await account.cookieHash()) === null) return 'sign-in';
      let timer: NodeJS.Timeout | undefined;
      const check = await Promise.race([
        identify().catch(() => undefined),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), ACCESS_WITHIN_MS);
        }),
      ]);
      clearTimeout(timer);
      if (canCapture()) return 'form';
      if (check?.kind === 'signed-out') return 'sign-in';
      // The form can wait for the answer. Without a place for the text there is only the page.
      return outbox.canStore() ? 'form' : 'page';
    },

    /**
     * Saves a capture made in the shell's own window. It is on disk before anything is sent.
     * Resolves to what became of it, after a few seconds at most. Rejects when it cannot be
     * stored. `isOpen` tells whether the window still has the text if the server refuses it.
     */
    async capture(
      input: { mode: Capture['mode']; body: Record<string, string> },
      isOpen: () => boolean = () => true,
    ): Promise<CaptureResult> {
      if (reader === undefined) throw new Error('Nobody is signed in.');
      const item = { ...input, id: randomUUID(), owner: reader };
      if (!connection.isOnline()) {
        await outbox.putCapture(item);
        return { state: 'waiting' };
      }
      const result = results.follow(item.id, isOpen);
      try {
        await outbox.putCapture(item);
      } catch (error) {
        results.drop(item.id);
        throw error;
      }
      sendWaiting();
      return result;
    },

    /** Changes that wait for the user's decision. */
    attention: (): OutboxItem[] =>
      items().filter(
        ({ id, state }) => state !== 'waiting' && !results.isFollowed(id),
      ),
    /** Texts the user decided against in the last 30 days, the latest first. */
    kept: (): readonly OutboxItem[] =>
      reader === undefined ? [] : outbox.kept(reader),
    /** The title of the note an item belongs to, if this computer knows it. */
    titleOf: async (item: OutboxItem): Promise<string | undefined> =>
      item.kind === 'note'
        ? (item.title ??
          (await titleInCopy(item.threadId).catch(() => undefined)))
        : undefined,

    useMine: (id: string) =>
      decide((account) => sender.sendAnyway(id, account)),
    keepOther: (id: string) =>
      decide((account) => sender.keepOther(id, account)),
    keepBoth: (id: string) => decide((account) => sender.keepBoth(id, account)),

    /** Takes the question away. The text can be copied for another 30 days. */
    giveUp: (id: string, gaveUp?: GivenUp): Promise<void> =>
      outbox.giveUp(id, gaveUp),

    /** The month's notes are used up, but a link can still be kept as a link. */
    async saveAsBookmark(id: string): Promise<void> {
      const item = outbox.get(id);
      if (item?.kind !== 'capture' || !item.body.sourceUrl) return;
      const { sourceUrl, collectionId, ...rest } = item.body;
      await outbox.putCapture({
        id: randomUUID(),
        owner: item.owner,
        mode: 'bookmark',
        body: { sourceUrl, ...(collectionId ? { collectionId } : {}) },
        spaceId: item.spaceId,
      });
      // Only once the link is on disk under its new key.
      if (rest.pastedText === undefined) await outbox.remove(id);
      else await outbox.giveUp(id);
      if (connection.isOnline()) sendWaiting();
    },

    async tryAgain(id: string): Promise<void> {
      const item = outbox.get(id);
      if (item?.kind === 'capture' && item.reason === CHECK_LIBRARY) {
        // The server has forgotten the old key, and the user has checked: this is a new save.
        await outbox.putCapture({ ...item, id: randomUUID() });
        await outbox.remove(id);
      } else {
        await outbox.update(id, (draft) => {
          draft.state = 'waiting';
          draft.reason = undefined;
          draft.setAsideAt = undefined;
          draft.attempts = undefined;
          draft.notBefore = undefined;
          if (draft.kind === 'note') draft.retried = true;
        });
      }
      if (connection.isOnline()) sendWaiting();
    },

    tryNow,

    /** Somebody has chosen to sign out, so nobody has to be told that they are signed out. */
    signingOut(): void {
      signOutWantedAt = now();
    },

    /** Somebody is waiting for the connection. Resolves to whether it is there in time. */
    async reconnect(withinMs: number): Promise<boolean> {
      await atMost(withinMs, connection.hint());
      return connection.isOnline();
    },

    status,
    summary: (): CopySummary & { canStore: boolean } => ({
      ...copy.summary(),
      canStore: copy.isOpen(),
    }),
    /** The user asked for it, so a connection that seemed lost is tried again first. */
    async updateNow(): Promise<boolean> {
      updating = true;
      reportStatus();
      try {
        await connection.hint();
        return await syncNow();
      } finally {
        updating = false;
        reportStatus();
      }
    },
    syncNow,

    keepsCopy: () => keepCopy,

    /** Turning the copy off deletes it. Unsent changes are not part of it and stay. */
    async setKeepCopy(keep: boolean): Promise<void> {
      if (keep === keepCopy) return;
      keepCopy = keep;
      const owner = copy.owner();
      await copy.clear();
      openedFrame = undefined;
      if (owner) await copy.setOwner(owner);
      if (keep) scheduleSync(0);
    },

    async close(): Promise<void> {
      connection.stop();
      clearTimeout(syncTimer);
      clearTimeout(sendTimer);
      clearTimeout(checkTimer);
      clearTimeout(holdTimer);
      clearTimeout(networkTimer);
      for (const timer of noteTimers.values()) clearTimeout(timer);
      await copy.save();
    },
  };
}

export type OfflineMode = ReturnType<typeof createOfflineMode>;
