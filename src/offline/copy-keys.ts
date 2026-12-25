// Names for the things kept in the local copy. The page asks for the same data in several spellings
// (extra parameters for warming, highlighting or choosing a route), so every request is reduced to
// one name here. The sync stores under the same names.

export const LIBRARY_PATH = '/library';
export const LIBRARY_DOCUMENT = `page:${LIBRARY_PATH}`;
export const LIBRARY_ROUTE = 'routes/library';
export const NOTE_ROUTE = 'routes/library.thread';
const NOTE_PAGE_ROUTE = 'routes/thread';

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const NOTE_PATH = new RegExp(`^/(?:threads|library/t)/(${UUID})$`, 'i');
const PREVIEW_PATH = new RegExp(`^/api/threads/${UUID}/preview$`, 'i');

// Parameters that choose how a page is fetched, not what is in it.
const FETCH_PARAMS = ['_routes', '_warm', 'append', 'index'];

/** The note a path shows, on its own page or over the Library. */
export function noteIdFrom(pathname: string): string | undefined {
  return NOTE_PATH.exec(pathname)?.[1].toLowerCase();
}

function withSearch(prefix: string, pathname: string, params: URLSearchParams) {
  params.sort();
  const search = params.toString();
  return `${prefix}:${pathname}${search ? `?${search}` : ''}`;
}

/** The page behind a React Router data URL: "/library.data" is "/library" and "/_.data" is "/". */
export function dataPagePath(pathname: string): string | undefined {
  if (pathname.endsWith('/_.data')) return pathname.slice(0, -'_.data'.length);
  if (pathname.endsWith('.data')) return pathname.slice(0, -'.data'.length);
  return undefined;
}

export const noteKey = (noteId: string) => `data:/library/t/${noteId}`;

/** The name of a page's loader data. `path` may carry a query. */
export function pageKey(path: string, routes: string | null = null): string {
  const url = new URL(path, 'https://copy.invalid');
  const params = url.searchParams;
  for (const name of FETCH_PARAMS) params.delete(name);
  const noteId = noteIdFrom(url.pathname);
  if (noteId !== undefined) {
    if (routes !== LIBRARY_ROUTE) return noteKey(noteId);
    // The grid behind an open note. Only the note uses `q`.
    params.delete('q');
    return withSearch('data', LIBRARY_PATH, params);
  }
  if (url.pathname === '/settings') params.delete('section');
  return withSearch('data', url.pathname, params);
}

/** The name of anything that is not page data: build files, images and API answers. */
export function fileKey(path: string): string {
  const url = new URL(path, 'https://copy.invalid');
  // A new version of a preview replaces the old one, and an old one is better than none.
  if (PREVIEW_PATH.test(url.pathname)) return `file:${url.pathname}`;
  return withSearch('file', url.pathname, url.searchParams);
}

/** A note is stored once, under the overlay's route. Its own page asks for it by another name. */
export function storedRouteFor(routes: string | null): string | undefined {
  return routes === NOTE_PAGE_ROUTE ? NOTE_ROUTE : undefined;
}
