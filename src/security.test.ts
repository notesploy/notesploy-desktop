import { describe, expect, it } from 'vitest';
import { isAllowedOrigin, isSafeExternalUrl } from './security';

describe('isAllowedOrigin', () => {
  const appOrigin = 'https://app.notesploy.com';

  it('accepts a page on the exact app origin', () => {
    expect(
      isAllowedOrigin('https://app.notesploy.com/notes?id=1', appOrigin),
    ).toBe(true);
  });

  it('accepts the exact HTTP development origin', () => {
    expect(
      isAllowedOrigin('http://localhost:5173/notes', 'http://localhost:5173'),
    ).toBe(true);
  });

  it.each([
    'https://app.notesploy.com.evil.com',
    'https://sub.app.notesploy.com',
    'http://app.notesploy.com',
    'https://app.notesploy.com:8443',
    'https://app.notesploy.com@evil.com',
    'blob:https://app.notesploy.com/example',
    'malformed',
  ])('rejects %s', (url) => {
    expect(isAllowedOrigin(url, appOrigin)).toBe(false);
  });
});

describe('isSafeExternalUrl', () => {
  it.each(['https://example.com/path', 'mailto:help@notesploy.com'])(
    'accepts %s',
    (url) => expect(isSafeExternalUrl(url)).toBe(true),
  );

  it.each([
    'http://example.com',
    'file:///C:/example.txt',
    'javascript:alert(1)',
    'data:text/html,example',
    'notesploy://example',
    'https://',
    '//example.com',
    'not a URL',
  ])('rejects %s', (url) => {
    expect(isSafeExternalUrl(url)).toBe(false);
  });
});
