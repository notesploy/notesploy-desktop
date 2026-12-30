import { isAllowedOrigin } from './security';

// Electron-free memory of the workspace page the window showed last, so the app can reopen there.
// main.ts passes the file access in.

const UUID =
  '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
// Collections, spaces, guides, chats and saved pages. A generated space is named 'category-<uuid>',
// and '/bookmarks/clean-up' has a word in its place.
const ID = '[a-z0-9_-]{1,64}';

// The signed-in workspace pages, as in the web app's routes. Sign-in, sharing, invitation and
// consent pages are left out on purpose: their addresses can hold secrets, and reopening on one
// makes no sense.
const WORKSPACE_PATHS = [
  '/library',
  `/library/t/${UUID}`,
  `/library/(?:collections|spaces)(?:/${ID})?`,
  `/threads/${UUID}`,
  `/(?:guides|ask)(?:/${ID})?`,
  '/flashcards',
  '/follows',
  `/bookmarks(?:/${ID})?`,
  '/settings(?:/help|/import)?',
];
const WORKSPACE_PATTERN = new RegExp(`^(?:${WORKSPACE_PATHS.join('|')})$`, 'i');

/** True for a path (no query or fragment) of a signed-in workspace page. */
export function isWorkspacePath(pathname: string): boolean {
  return WORKSPACE_PATTERN.test(pathname);
}

export interface LastPageOptions {
  // Reads the remembered path. May throw when nothing was stored yet.
  read(): string;
  write(text: string): void;
}

export interface LastPage {
  record(url: string, appOrigin: string): void;
  path(): string | undefined;
  clear(): void;
}

export function createLastPage(options: LastPageOptions): LastPage {
  // What is remembered now, and what the file is known to hold. They differ only after a write
  // that failed, which the next change then tries again.
  let current: string | undefined;
  let stored = '';

  function load(): string {
    if (current === undefined) {
      try {
        stored = options.read();
      } catch {
        // Nothing stored yet, or the file cannot be read: start with nothing remembered.
      }
      current = stored;
    }
    return current;
  }

  function store(path: string): void {
    load();
    current = path;
    if (path === stored) return;
    try {
      options.write(path);
      stored = path;
    } catch {
      // Best effort: the app opens on its home page instead.
    }
  }

  return {
    // Only the path is kept. A query or fragment can hold private text such as a search.
    record(url, appOrigin) {
      const pathname = URL.parse(url)?.pathname;
      if (pathname === undefined || !isAllowedOrigin(url, appOrigin)) return;
      if (isWorkspacePath(pathname)) store(pathname);
    },

    // Checked again, because the file could have been changed outside the app.
    path() {
      const path = load();
      return isWorkspacePath(path) ? path : undefined;
    },

    clear() {
      store('');
    },
  };
}
