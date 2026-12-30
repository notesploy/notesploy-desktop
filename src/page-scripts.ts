// Small scripts main.ts runs in Notesploy's page. The web app's router is reachable as
// window.__reactRouterDataRouter, but that is React Router's own business and may go away, so
// every caller has a way to go on without it.

const ROUTER = `
  const deadline = Date.now() + WAIT;
  let router;
  // The page is on screen a moment before its router is ready.
  while (!(router = window.__reactRouterDataRouter)?.state?.initialized) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
`;

const withRouter = (waitMs: number, code: string) =>
  `(async () => {${ROUTER.replace('WAIT', String(waitMs))}${code}})()`;

const sleep = '(ms) => new Promise((resolve) => setTimeout(resolve, ms))';

// The editor answers the browser's question before a page is left: it saves what is not saved yet
// and says whether there was anything. So the question is put to it here, without leaving.
const SAVED = `
  const sleep = ${sleep};
  const isEditing = () => document.querySelector(
    '.rich-note-editor-content[contenteditable="true"]',
  ) !== null;
  const isSaved = () =>
    window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const isBusy = () =>
    [...router.state.fetchers.values()].some(({ state }) => state !== 'idle');
  async function saveAll(limit) {
    const until = Date.now() + limit;
    for (let tries = 0; tries < 3; tries++) {
      // A save starts a moment after it was asked for.
      await sleep(50);
      while (isBusy() && Date.now() < until) await sleep(25);
      if (isSaved()) return true;
      if (Date.now() >= until) return false;
    }
    return false;
  }
`;

// How long a page that is being left may take to save the last words.
const SAVE_WITHIN_MS = 6_000;

/**
 * Opens a path inside the running page, as a click on a link would. Resolves to false if it
 * cannot, or if the last change could not be saved.
 */
export function navigateScript(path: string, waitMs = 5_000): string {
  // JSON is a safe JavaScript literal here: the script is evaluated, never put into HTML.
  return withRouter(
    waitMs,
    `${SAVED}
    // The editor saves to its own page when it loses the focus. Later would be too late.
    if (isEditing()) document.activeElement?.blur();
    if (!isSaved() && !(await saveAll(${SAVE_WITHIN_MS}))) return false;
    await router.navigate(${JSON.stringify(path)});
    return true;`,
  );
}

// How long the app waits for that when the page is about to go: to quit, to close or to load again.
export const LEAVE_WITHIN_MS = 4_000;

// The page has to give up well before that, or its answer comes too late and it counts as hung. The
// clock of a page that nobody sees ticks only once a second.
const PAGE_GIVES_UP_MS = LEAVE_WITHIN_MS - 1_500;

// A page without the web app's router has nothing that could save by itself.
const SAVE_NOW = `(async () => {
  const router = window.__reactRouterDataRouter;${SAVED}
  try {
    if (isSaved()) return 'saved';
    if (!router?.state?.fetchers) return 'unsaved';
    return (await saveAll(${PAGE_GIVES_UP_MS})) ? 'saved' : 'unsaved';
  } catch {
    return 'unsaved';
  }
})()`;

/** 'silent' is a page that hangs or is gone. There is nothing to be had from it. */
export type SaveResult = 'saved' | 'unsaved' | 'silent';

/** Has the page save what is not saved yet, and says how that went. Never takes longer than this. */
export async function saveInPage(
  target: ScriptTarget,
  limitMs = LEAVE_WITHIN_MS,
): Promise<SaveResult> {
  const result = await answerFrom(target, SAVE_NOW, limitMs);
  return result === 'saved' || result === 'unsaved' ? result : 'silent';
}

const REFRESH = `
  // Tells the web app that the pages it has in memory are old.
  const age = () => window.dispatchEvent(new Event('focus'));
  const refreshLater = () => {
    if (window.__notesployRefreshWaits) return;
    window.__notesployRefreshWaits = true;
    void (async () => {
      while (isEditing()) await sleep(500);
      window.__notesployRefreshWaits = false;
      await refresh();
    })();
  };
  const refresh = async () => {
    // A save that failed is made once more. Without it, the page would go on saying so.
    if (!isSaved()) await saveAll(${SAVE_WITHIN_MS});
    if (isEditing()) return refreshLater();
    age();
    if (keepsLists && document.querySelector('[data-loses-pages]')) return;
    await router.revalidate();
    // Opened while the data was on its way, so the editor does not show it (open-notes.ts).
    if (isEditing()) refreshLater();
  };
`;

/**
 * Reads the page's data again without losing what the user is doing. An open editor would not
 * show it. So while someone is editing, this only leaves word to do it once they have finished.
 */
export function refreshScript({
  waitMs = 5_000,
  /** A list that was made longer by scrolling would jump back to its start, so it stays. */
  keepsLists = false,
} = {}): string {
  return withRouter(
    waitMs,
    `const keepsLists = ${keepsLists};${SAVED}${REFRESH}
    if (isEditing()) {
      age();
      refreshLater();
    } else {
      await refresh();
    }
    return true;`,
  );
}

/** Only the second half: something was held back from the open editor, and is read again later. */
export function refreshAfterEditingScript(waitMs = 5_000): string {
  return withRouter(
    waitMs,
    `const keepsLists = false;${SAVED}${REFRESH}
    if (isEditing()) refreshLater();
    return true;`,
  );
}

/**
 * True when loading the page again would lose nothing: no text in a field, no open dialog, and
 * nothing the page itself would ask about. React writes what is typed into defaultValue too, so
 * that says nothing.
 */
export const NOTHING_TYPED = `(() => {
  if (!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))) return false;
  if (document.querySelector('[role="dialog"], [contenteditable="true"]')) return false;
  return [...document.querySelectorAll('input, textarea')].every((field) =>
    ['checkbox', 'radio', 'hidden'].includes(field.type) || field.value === '');
})()`;

/**
 * The page asked for another one and stays after all. The web app frees the button for the
 * checkout only when a page is shown again.
 */
export const PAGE_STAYS = `window.dispatchEvent(
  new PageTransitionEvent('pageshow', { persisted: true }))`;

/** True for a page the web app itself has made, whatever its status. */
export const IS_WEB_APP = `'__reactRouterContext' in window`;

export interface ScriptTarget {
  executeJavaScript(code: string): Promise<unknown>;
}

/** Runs a script, but never waits for a page that hangs or goes away. False when it did not work. */
export async function runInPage(
  target: ScriptTarget,
  script: string,
  limitMs = 20_000,
): Promise<boolean> {
  return (await answerFrom(target, script, limitMs)) === true;
}

async function answerFrom(
  target: ScriptTarget,
  script: string,
  limitMs: number,
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      target.executeJavaScript(script),
      new Promise((resolve) => {
        timer = setTimeout(resolve, limitMs);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
