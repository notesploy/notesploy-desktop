import { describe, expect, it } from 'vitest';
import {
  dataPagePath,
  fileKey,
  LIBRARY_ROUTE,
  NOTE_ROUTE,
  noteIdFrom,
  noteKey,
  pageKey,
  storedRouteFor,
} from './copy-keys';

const NOTE = 'a1b2c3d4-0000-4000-8000-00000000000a';
const OTHER = 'a1b2c3d4-0000-4000-8000-00000000000b';

/** The name the responder looks up for a data request, taken from the request's own address. */
function requested(address: string): string {
  const url = new URL(address, 'https://app.test');
  const path = dataPagePath(url.pathname) ?? 'not a data request';
  return pageKey(path + url.search, url.searchParams.get('_routes'));
}

describe('dataPagePath', () => {
  // The addresses React Router 8.5.1 makes for these pages.
  it.each([
    ['/_.data', '/'],
    ['/library.data', '/library'],
    [`/library/t/${NOTE}.data`, `/library/t/${NOTE}`],
    ['/library/spaces/category-a.b.data', '/library/spaces/category-a.b'],
    ['/library/_.data', '/library/'],
  ])('reads %s as the page %s', (address, page) => {
    expect(dataPagePath(address)).toBe(page);
  });

  it('knows a page or a file from page data', () => {
    for (const path of ['/', '/library', '/assets/data.js', '/api/data']) {
      expect(dataPagePath(path)).toBeUndefined();
    }
  });
});

describe('noteIdFrom', () => {
  it('finds the note on its own page and over the Library', () => {
    expect(noteIdFrom(`/threads/${NOTE}`)).toBe(NOTE);
    expect(noteIdFrom(`/library/t/${NOTE}`)).toBe(NOTE);
    // The server gives ids in small letters, a link need not.
    expect(noteIdFrom(`/threads/${NOTE.toUpperCase()}`)).toBe(NOTE);
  });

  it('takes nothing else for a note', () => {
    for (const path of [
      '/library',
      '/threads',
      `/threads/${NOTE}/more`,
      `/threads/${NOTE}0`,
      `/api/threads/${NOTE}`,
      `/library/collections/${NOTE}`,
      `/library/spaces/${NOTE}`,
      '/threads/a1b2c3d400004000800000000000000a',
    ]) {
      expect(noteIdFrom(path)).toBeUndefined();
    }
  });
});

describe('pageKey', () => {
  it('has one name for a note, however the page asks for it', () => {
    const upper = NOTE.toUpperCase();
    for (const address of [
      `/library/t/${NOTE}.data?_routes=routes%2Flibrary.thread`,
      `/library/t/${NOTE}.data?query=tea&q=tea&_routes=routes%2Flibrary.thread`,
      `/threads/${NOTE}.data?_routes=routes%2Fthread`,
      `/threads/${upper}.data?note=${OTHER}&_routes=routes%2Fthread`,
      `/threads/${NOTE}.data?_warm=1&_routes=routes%2Fthread`,
      `/threads/${NOTE}.data`,
    ]) {
      expect(requested(address)).toBe(noteKey(NOTE));
    }
    expect(noteKey(NOTE)).not.toBe(noteKey(OTHER));
  });

  it('answers the grid behind an open note as the Library', () => {
    const grid = (path: string) =>
      requested(`${path}&_routes=${encodeURIComponent(LIBRARY_ROUTE)}`);
    expect(grid(`/library/t/${NOTE}.data?`)).toBe(pageKey('/library'));
    // `q` marks the match inside the note. The grid's own search is `query`.
    expect(grid(`/library/t/${NOTE}.data?q=tea&query=tea&tag=x`)).toBe(
      pageKey('/library?query=tea&tag=x'),
    );
    expect(grid(`/library/t/${NOTE}.data?query=tea`)).not.toBe(
      pageKey('/library'),
    );
  });

  it('finds a further page of the Library while scrolling', () => {
    // The sync stores the address that the page before it names.
    const stored = pageKey('/library?cursor=a%2Bb%2F%3D');
    expect(
      requested(
        '/library.data?cursor=a%2Bb%2F%3D&append=1&_routes=routes%2Flibrary',
      ),
    ).toBe(stored);
    expect(stored).not.toBe(pageKey('/library'));
    expect(stored).not.toBe(pageKey('/library?cursor=a+b%2F%3D'));
  });

  it('ignores the order and spelling of parameters', () => {
    expect(
      requested('/library.data?tag=a+b&_warm=1&query=%C3%A9&_routes=x&index'),
    ).toBe(pageKey('/library?query=é&tag=a%20b'));
  });

  it('keeps pages with different content apart', () => {
    const keys = [
      '/library',
      '/library?query=tea',
      '/library?query=Tea',
      '/library?tag=tea',
      '/library/spaces?picker=1',
      '/library/spaces?picker=guide',
      `/library/spaces/${NOTE}`,
      `/library/collections/${NOTE}`,
      `/library/t/${NOTE}`,
      '/bookmarks',
      `/bookmarks?collection=${NOTE}`,
      '/settings',
      '/settings/help',
      '/',
    ].map((path) => pageKey(path));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('opens every section of the settings from the one stored page', () => {
    expect(
      requested('/settings.data?section=plan&_routes=routes%2Fsettings'),
    ).toBe(pageKey('/settings'));
  });
});

describe('fileKey', () => {
  it('has one name for every version of a note preview', () => {
    const preview = `/api/threads/${NOTE}/preview`;
    expect(fileKey(`${preview}?v=2`)).toBe(fileKey(`${preview}?v=1`));
    expect(fileKey(preview)).toBe(fileKey(`${preview}?v=1`));
    expect(fileKey(preview)).not.toBe(fileKey(`/api/threads/${OTHER}/preview`));
  });

  it('keeps every other parameter, and never mixes files with pages', () => {
    const sidebar = '/resources/sidebar?owner=';
    expect(fileKey(`${sidebar}a`)).not.toBe(fileKey(`${sidebar}b`));
    expect(fileKey('/api/threads?a=1&b=2')).toBe(
      fileKey('/api/threads?b=2&a=1'),
    );
    expect(fileKey(`/api/threads/${NOTE}/crops/${OTHER}`)).not.toBe(
      fileKey(`/api/threads/${NOTE}/crops/${NOTE}`),
    );
    expect(fileKey('/library')).not.toBe(pageKey('/library'));
  });
});

describe('storedRouteFor', () => {
  it('names the stored route only when the page asks by another name', () => {
    expect(storedRouteFor('routes/thread')).toBe(NOTE_ROUTE);
    expect(storedRouteFor(NOTE_ROUTE)).toBeUndefined();
    expect(storedRouteFor(null)).toBeUndefined();
  });
});
