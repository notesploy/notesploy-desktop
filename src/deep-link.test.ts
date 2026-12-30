import path from 'node:path';
import type { App } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  findDeepLinkInArgv,
  isAllowedAppPath,
  parseDeepLink,
  PROTOCOL,
  registerProtocol,
  setupSingleInstance,
} from './deep-link';

const CODE = 'A'.repeat(43);

describe('PROTOCOL', () => {
  it('is notesploy-desktop', () => {
    expect(PROTOCOL).toBe('notesploy-desktop');
  });
});

describe('parseDeepLink', () => {
  it('reads an auth code of 43 base64url characters', () => {
    const code = 'aB3_-xY9'.repeat(5) + 'abc';
    expect(code).toHaveLength(43);
    expect(parseDeepLink(`notesploy-desktop://auth?code=${code}`)).toEqual({
      type: 'auth',
      code,
    });
  });

  it.each([
    `notesploy-desktop://auth?code=${'A'.repeat(42)}`,
    `notesploy-desktop://auth?code=${'A'.repeat(44)}`,
    `notesploy-desktop://auth?code=${'A'.repeat(42)}+`,
    `notesploy-desktop://auth?code=${'A'.repeat(42)}%3D`,
    'notesploy-desktop://auth',
    `notesploy-desktop://auth?code=${CODE}&code=${CODE}`,
  ])('rejects a malformed auth link %s', (raw) => {
    expect(parseDeepLink(raw)).toBeNull();
  });

  it.each([
    '/threads/abc123',
    '/library',
    '/share',
    '/settings',
    '/bookmarks',
    '/guides',
    '/guides/abc123',
    '/ask',
    '/ask/abc123',
    '/flashcards',
    '/follows',
    '/',
  ])('opens the in-app path %s', (appPath) => {
    const raw = `notesploy-desktop://open?path=${encodeURIComponent(appPath)}`;
    expect(parseDeepLink(raw)).toEqual({ type: 'open', path: appPath });
  });

  it('drops every query on destinations that take none', () => {
    const open = (appPath: string) =>
      parseDeepLink(
        `notesploy-desktop://open?path=${encodeURIComponent(appPath)}`,
      );
    expect(open('/library?filter=unread')).toEqual({
      type: 'open',
      path: '/library',
    });
    expect(open('/threads/abc123?tab=notes&x=1')).toEqual({
      type: 'open',
      path: '/threads/abc123',
    });
    expect(open('/settings?redirect=https://evil.test')).toEqual({
      type: 'open',
      path: '/settings',
    });
  });

  it('keeps only url, text and title on /share and drops other parameters', () => {
    const raw = `notesploy-desktop://open?path=${encodeURIComponent(
      '/share?url=https://example.com/a?b=c&text=hello&title=T&evil=1&admin=true',
    )}`;
    const link = parseDeepLink(raw);
    expect(link?.type).toBe('open');
    const path = link?.type === 'open' ? link.path : '';
    expect(path.startsWith('/share?')).toBe(true);
    const params = new URL(path, 'https://app.notesploy.com').searchParams;
    expect([...params.keys()].sort()).toEqual(['text', 'title', 'url']);
    expect(params.get('url')).toBe('https://example.com/a?b=c');
    expect(params.get('text')).toBe('hello');
    expect(params.get('title')).toBe('T');
    expect(params.has('evil')).toBe(false);
  });

  it('comes back to the plan after a payment in the browser', () => {
    expect(
      parseDeepLink(
        'notesploy-desktop://open?path=%2Fsettings%3Fsection%3Dplan%26upgraded%3D1',
      ),
    ).toEqual({ type: 'open', path: '/settings?section=plan&upgraded=1' });
    expect(
      parseDeepLink(
        'notesploy-desktop://open?path=%2Fsettings%3Fsection%3Dplan%26token%3Dx',
      ),
    ).toEqual({ type: 'open', path: '/settings?section=plan' });
  });

  it('re-encodes kept share values so a slash or hash cannot change the path', () => {
    const link = parseDeepLink(
      `notesploy-desktop://open?path=${encodeURIComponent('/share?text=a/b%2Fc#d')}`,
    );
    expect(link?.type).toBe('open');
    const path = link?.type === 'open' ? link.path : '';
    expect(path.split('?')[0]).toBe('/share');
    // The value decodes to 'a/b/c#d'; re-encoding keeps '/' and '#' inside the text parameter.
    expect(
      new URL(path, 'https://app.notesploy.com').searchParams.get('text'),
    ).toBe('a/b/c#d');
  });

  it.each([
    '/admin',
    '/threadsx',
    '/libraryx',
    '/asking',
    // Pages the web app no longer has.
    '/spaces/work',
    '/rediscover',
    '/search?q=tea',
    '/threads',
    '/oauth/consent',
    '/api/notes',
    '/settings/../admin',
    '/threads/../../admin',
    '/%2e%2e/admin',
    '//evil.test/threads/1',
    'https://evil.test/library',
    'javascript:alert(1)',
    '\\\\evil.test\\share',
    'threads/abc',
    '/library\nx',
    '/library#frag',
    '/library with space',
  ])('refuses the path %s', (appPath) => {
    const raw = `notesploy-desktop://open?path=${encodeURIComponent(appPath)}`;
    expect(parseDeepLink(raw)).toBeNull();
  });

  it('refuses a path over 512 characters', () => {
    const appPath = `/library/${'x'.repeat(512)}`;
    expect(
      parseDeepLink(
        `notesploy-desktop://open?path=${encodeURIComponent(appPath)}`,
      ),
    ).toBeNull();
  });

  it.each([
    'notesploy-desktop://open',
    'notesploy-desktop://open?path=/library&path=/settings',
    'notesploy-desktop://unknown?path=/library',
    'notesploy-desktop://auth/extra?code=' + CODE,
    'notesploy-desktop://user:pw@open?path=/library',
    'notesploy-desktop://open?path=/library#x',
    'https://app.notesploy.com/library',
    'notesploy://auth?code=' + CODE,
    'NOTESPLOY-DESKTOP://auth?code=' + CODE,
    'not a link',
    '',
  ])('refuses %s', (raw) => {
    expect(parseDeepLink(raw)).toBeNull();
  });

  it('refuses a non-string or an over-long link', () => {
    expect(parseDeepLink(undefined)).toBeNull();
    expect(parseDeepLink(42)).toBeNull();
    expect(
      parseDeepLink(`notesploy-desktop://open?path=/${'x'.repeat(2100)}`),
    ).toBeNull();
  });
});

describe('isAllowedAppPath', () => {
  it('accepts only single-slash paths under the listed prefixes', () => {
    expect(isAllowedAppPath('/threads/1')).toBe(true);
    expect(isAllowedAppPath('/threads/')).toBe(false);
    expect(isAllowedAppPath('/bookmarks')).toBe(true);
    expect(isAllowedAppPath('/bookmarksy')).toBe(false);
    expect(isAllowedAppPath(['/library'])).toBe(false);
  });
});

describe('findDeepLinkInArgv', () => {
  it('finds the first valid link among command-line arguments', () => {
    const argv = [
      'C:\\Program Files\\Notesploy\\Notesploy.exe',
      '--inspect=5858',
      'notesploy-desktop://open?path=/bookmarks',
      `notesploy-desktop://auth?code=${CODE}`,
    ];
    expect(findDeepLinkInArgv(argv)).toEqual({
      type: 'open',
      path: '/bookmarks',
    });
  });

  it('returns null when no argument is a valid link', () => {
    expect(
      findDeepLinkInArgv(['Notesploy.exe', 'notesploy-desktop://open?path=/x']),
    ).toBeNull();
    expect(findDeepLinkInArgv([])).toBeNull();
  });
});

function fakeApp(lockHeld: boolean) {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const app = {
    requestSingleInstanceLock: vi.fn(() => lockHeld),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      listeners.set(event, listener);
    }),
    setAsDefaultProtocolClient: vi.fn(() => true),
  };
  return { app, listeners };
}

describe('setupSingleInstance', () => {
  it('returns false and wires nothing when another copy holds the lock', () => {
    const { app } = fakeApp(false);
    const onSecondInstance = vi.fn();
    const onOpenUrl = vi.fn();
    const ok = setupSingleInstance({
      app: app as unknown as Pick<App, 'requestSingleInstanceLock' | 'on'>,
      onSecondInstance,
      onOpenUrl,
    });
    expect(ok).toBe(false);
    expect(app.on).not.toHaveBeenCalled();
  });

  it('passes a second launch argv to the running copy', () => {
    const { app, listeners } = fakeApp(true);
    const onSecondInstance = vi.fn();
    const ok = setupSingleInstance({
      app: app as unknown as Pick<App, 'requestSingleInstanceLock' | 'on'>,
      onSecondInstance,
      onOpenUrl: vi.fn(),
    });
    expect(ok).toBe(true);
    const argv = ['Notesploy.exe', 'notesploy-desktop://open?path=/library'];
    listeners.get('second-instance')?.({}, argv, 'C:\\');
    expect(onSecondInstance).toHaveBeenCalledWith(argv);
  });

  it('takes macOS open-url, cancels the default and forwards the URL', () => {
    const { app, listeners } = fakeApp(true);
    const onOpenUrl = vi.fn();
    setupSingleInstance({
      app: app as unknown as Pick<App, 'requestSingleInstanceLock' | 'on'>,
      onSecondInstance: vi.fn(),
      onOpenUrl,
    });
    const event = { preventDefault: vi.fn() };
    const url = `notesploy-desktop://auth?code=${CODE}`;
    listeners.get('open-url')?.(event, url);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(onOpenUrl).toHaveBeenCalledWith(url);
  });
});

describe('registerProtocol', () => {
  it('registers the bare protocol for a packaged app', () => {
    const { app } = fakeApp(true);
    expect(
      registerProtocol({
        app: app as unknown as Pick<App, 'setAsDefaultProtocolClient'>,
        isPackaged: true,
        execPath: 'C:\\Notesploy\\Notesploy.exe',
        argv: ['Notesploy.exe'],
        platform: 'win32',
      }),
    ).toBe(true);
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith(PROTOCOL);
  });

  it('passes the electron binary and the entry script on Windows in development', () => {
    const { app } = fakeApp(true);
    registerProtocol({
      app: app as unknown as Pick<App, 'setAsDefaultProtocolClient'>,
      isPackaged: false,
      execPath: 'C:\\electron.exe',
      argv: ['electron.exe', '.vite/build/main.cjs'],
      platform: 'win32',
    });
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith(
      PROTOCOL,
      'C:\\electron.exe',
      [path.resolve('.vite/build/main.cjs')],
    );
  });

  it('registers the bare protocol in development off Windows', () => {
    const { app } = fakeApp(true);
    registerProtocol({
      app: app as unknown as Pick<App, 'setAsDefaultProtocolClient'>,
      isPackaged: false,
      execPath: '/usr/bin/electron',
      argv: ['electron', 'main.cjs'],
      platform: 'linux',
    });
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith(PROTOCOL);
  });
});
