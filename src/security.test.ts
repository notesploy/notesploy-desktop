import { describe, expect, it, vi } from 'vitest';
import {
  guardFrameNavigation,
  isAllowedConsentRedirect,
  isAllowedOrigin,
  isLoopbackHttpUrl,
  isSafeExternalUrl,
} from './security';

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
  it.each([
    'https://example.com/path',
    'http://example.com/source?id=1',
    'http://127.0.0.1:8080/callback',
    'mailto:help@notesploy.com',
  ])('accepts %s', (url) => expect(isSafeExternalUrl(url)).toBe(true));

  it.each([
    'https://user:secret@example.com/',
    'https://user@example.com/',
    'http://user:secret@example.com/',
    'file:///C:/example.txt',
    'javascript:alert(1)',
    'data:text/html,example',
    'notesploy://example',
    'cursor://callback?code=1',
    'https://',
    '//example.com',
    'not a URL',
  ])('rejects %s', (url) => {
    expect(isSafeExternalUrl(url)).toBe(false);
  });
});

describe('isLoopbackHttpUrl', () => {
  it.each([
    'http://127.0.0.1:52000/callback',
    'http://localhost/callback',
    'http://localhost:3000/',
    'http://[::1]:9000/cb',
  ])('accepts %s', (url) => expect(isLoopbackHttpUrl(url)).toBe(true));

  it.each([
    'https://localhost/callback',
    'http://example.com/callback',
    'http://127.0.0.1.evil.com/',
    'http://user:pw@localhost/',
  ])('rejects %s', (url) => expect(isLoopbackHttpUrl(url)).toBe(false));
});

describe('isAllowedConsentRedirect', () => {
  it.each([
    'https://claude.ai/api/mcp/auth_callback?code=abc&state=xyz',
    'http://127.0.0.1:52000/callback?code=abc',
    'http://localhost/callback',
    'http://[::1]:9000/cb',
    'cursor://anysphere.cursor-mcp/oauth/callback?code=abc',
    'vscode://ms-vscode.vscode/callback',
    'com.example.app:/oauth2redirect',
  ])('accepts %s', (url) => {
    expect(isAllowedConsentRedirect(url)).toBe(true);
  });

  it.each([
    'http://example.com/callback',
    'https://user:pw@claude.ai/cb',
    'https://claude.ai/cb#token',
    'https://',
    'cursor://callback with space',
    'cursor://callback\\evil',
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///C:/secrets.txt',
    'blob:https://claude.ai/id',
    'about:blank',
    'mailto:someone@example.com',
    'tel:+15555550100',
    'shell:Startup',
    'ms-settings:privacy',
    'search-ms:query=x',
    'intent://scan/#Intent;end',
    'chrome-extension://abc/page.html',
    'notesploy-desktop://open?path=/library',
    'notesploy://auth?code=x',
    'NOTESPLOY-DESKTOP://auth',
    'not a URL',
    '',
  ])('rejects %s', (url) => {
    expect(isAllowedConsentRedirect(url)).toBe(false);
  });

  it('refuses a URI longer than 2048 characters', () => {
    expect(isAllowedConsentRedirect(`https://a.test/${'x'.repeat(2048)}`)).toBe(
      false,
    );
  });
});

describe('guardFrameNavigation', () => {
  const appOrigin = 'https://app.notesploy.com';

  function frameEvent(url: string, isMainFrame = false) {
    return { url, isMainFrame, preventDefault: vi.fn() };
  }

  it('allows a subframe to move within the app origin or to about:blank', () => {
    const inside = frameEvent('https://app.notesploy.com/embed');
    expect(guardFrameNavigation(inside, appOrigin)).toBe(true);
    expect(inside.preventDefault).not.toHaveBeenCalled();

    const blank = frameEvent('about:blank');
    expect(guardFrameNavigation(blank, appOrigin)).toBe(true);
    expect(blank.preventDefault).not.toHaveBeenCalled();
  });

  it.each([
    'https://www.youtube.com/embed/x',
    'https://app.notesploy.com.evil.com/',
    'http://app.notesploy.com/',
    'javascript:alert(1)',
    'data:text/html,hi',
  ])('blocks a subframe navigation to %s', (url) => {
    const event = frameEvent(url);
    expect(guardFrameNavigation(event, appOrigin)).toBe(false);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it('leaves main-frame navigations to the will-navigate guard', () => {
    const event = frameEvent('https://example.com/', true);
    expect(guardFrameNavigation(event, appOrigin)).toBe(true);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });
});
