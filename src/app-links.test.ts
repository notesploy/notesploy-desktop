import { describe, expect, it } from 'vitest';
import { inAppPath } from './app-links';

const APP = 'https://app.notesploy.com';
const ID = '0b9f3c62-6a1e-4f0a-9d8e-2c1b7a5f4e30';

describe('inAppPath', () => {
  it.each([
    `/threads/${ID}?note=${ID}`,
    `/library/t/${ID}`,
    '/library?query=tax+return',
    `/guides/${ID}?tool=quiz`,
    `/bookmarks/${ID}?passage=3`,
    '/bookmarks/clean-up',
    '/settings/help#help-heading',
    '/settings',
    '/settings?section=billing',
  ])('keeps %s in the app, with its query and fragment', (path) => {
    expect(inAppPath(APP + path, APP)).toBe(path);
  });

  it.each([
    '/settings?section=security',
    '/settings?from=menu&section=security#top',
    '/settings?section=billing&section=security',
  ])('leaves %s to the system browser', (path) => {
    expect(inAppPath(APP + path, APP)).toBeUndefined();
  });

  it.each([
    `${APP}/`,
    `${APP}/login`,
    `${APP}/share?url=https://example.com`,
    `${APP}/oauth/consent?client_id=x`,
    `${APP}/resources/guides/${ID}/export`,
    `https://example.com/threads/${ID}`,
    `https://app.notesploy.com.example.com/library`,
    'http://app.notesploy.com/library',
    'https://notesploy.com/library',
    `blob:${APP}/library`,
    'mailto:hello@example.com',
    'javascript:alert(1)',
    'about:blank',
    '/library',
    '',
  ])('returns undefined for %s', (url) => {
    expect(inAppPath(url, APP)).toBeUndefined();
  });
});
