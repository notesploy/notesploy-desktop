import { describe, expect, it, vi } from 'vitest';
import { createLastPage, isWorkspacePath } from './last-page';

const APP = 'https://app.notesploy.com';
const ID = '0b9f3c62-6a1e-4f0a-9d8e-2c1b7a5f4e30';

function memory(initial = '') {
  const file = { text: initial };
  const read = vi.fn(() => file.text);
  const write = vi.fn((text: string) => {
    file.text = text;
  });
  return { file, read, write };
}

const WORKSPACE_PAGES = [
  '/library',
  `/library/t/${ID}`,
  '/library/collections',
  `/library/collections/${ID}`,
  '/library/spaces',
  `/library/spaces/${ID}`,
  `/library/spaces/category-${ID}`,
  `/threads/${ID}`,
  '/guides',
  `/guides/${ID}`,
  '/flashcards',
  '/follows',
  '/bookmarks',
  '/bookmarks/clean-up',
  `/bookmarks/${ID}`,
  '/ask',
  `/ask/${ID}`,
  '/settings',
  '/settings/help',
  '/settings/import',
];

const OTHER_PAGES = [
  '',
  '/',
  '/login',
  '/share',
  '/dashboard',
  '/onboarding/start',
  '/auth/verify',
  '/oauth/consent',
  '/reset-password',
  '/verify-email',
  '/invite/abc',
  '/extension/connect',
  '/resources/account/export',
  '/threads',
  '/threads/not-a-uuid',
  '/library/t/not-a-uuid',
  `/library/t/${ID}/extra`,
  '/library/other',
  '/library/',
  '/librarything',
  '/settings/delete-account',
  `/bookmarks/${ID}/extra`,
  '/bookmarks/',
  '/guides/a%2Fb',
  `/guides/${'a'.repeat(65)}`,
  '/library\n',
  '//library',
  'library',
];

describe('isWorkspacePath', () => {
  it.each(WORKSPACE_PAGES)('accepts %s', (path) => {
    expect(isWorkspacePath(path)).toBe(true);
  });

  it.each(OTHER_PAGES)('refuses %j', (path) => {
    expect(isWorkspacePath(path)).toBe(false);
  });
});

describe('createLastPage', () => {
  it('remembers a workspace page', () => {
    const { file, read, write } = memory();
    const page = createLastPage({ read, write });
    page.record(`${APP}/threads/${ID}`, APP);
    expect(page.path()).toBe(`/threads/${ID}`);
    expect(file.text).toBe(`/threads/${ID}`);
    expect(createLastPage({ read, write }).path()).toBe(`/threads/${ID}`);
  });

  it('drops the query and the fragment', () => {
    const { read, write } = memory();
    const page = createLastPage({ read, write });
    page.record(`${APP}/library?query=private+words#more`, APP);
    expect(write.mock.calls).toEqual([['/library']]);
    expect(page.path()).toBe('/library');
  });

  it.each([
    `${APP}/login`,
    `${APP}/share?text=private`,
    `${APP}/reset-password?token=secret`,
    'https://example.com/library',
    'http://app.notesploy.com/library',
    'data:text/html,offline',
    'about:blank',
    'not a url',
    '',
  ])('ignores %s and keeps the page it had', (url) => {
    const { read, write } = memory('/bookmarks');
    const page = createLastPage({ read, write });
    page.record(url, APP);
    expect(write).not.toHaveBeenCalled();
    expect(page.path()).toBe('/bookmarks');
  });

  it('does not write the same page twice, also across launches', () => {
    const { read, write } = memory('/library');
    const page = createLastPage({ read, write });
    page.record(`${APP}/library`, APP);
    page.record(`${APP}/library?query=a`, APP);
    expect(write).not.toHaveBeenCalled();
    page.record(`${APP}/ask`, APP);
    page.record(`${APP}/ask`, APP);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it.each([
    'https://example.com/library',
    '/login',
    '/library?query=x',
    '{"path":"/library"}',
    '/library\n',
  ])('does not trust a stored %j', (text) => {
    const { read, write } = memory(text);
    expect(createLastPage({ read, write }).path()).toBeUndefined();
  });

  it('forgets the page on clear, once', () => {
    const { file, read, write } = memory('/library');
    const page = createLastPage({ read, write });
    page.clear();
    page.clear();
    expect(page.path()).toBeUndefined();
    expect(file.text).toBe('');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('works without a stored file', () => {
    const write = vi.fn();
    const page = createLastPage({
      read: () => {
        throw new Error('ENOENT');
      },
      write,
    });
    expect(page.path()).toBeUndefined();
    page.clear();
    expect(write).not.toHaveBeenCalled();
    page.record(`${APP}/library`, APP);
    expect(write).toHaveBeenCalledWith('/library');
  });

  it('keeps working when a write fails, and tries again', () => {
    const { file, read } = memory('/library');
    const write = vi.fn((text: string) => {
      file.text = text;
    });
    write.mockImplementationOnce(() => {
      throw new Error('EBUSY');
    });
    const page = createLastPage({ read, write });
    page.clear();
    expect(page.path()).toBeUndefined();
    expect(file.text).toBe('/library');
    page.clear();
    expect(file.text).toBe('');
  });
});
