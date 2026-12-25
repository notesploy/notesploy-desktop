import { describe, expect, it, vi } from 'vitest';
import {
  createAccount,
  mayRead,
  OFFLINE_READING_MS,
  type CookieLike,
} from './account';
import type { CopyOwner } from './local-copy';

const COOKIE = '__Host-notesploy-session';
const NOW = Date.parse('2026-01-10T09:00:00Z');
const DAY = 24 * 60 * 60_000;

const sessionBody = (id: string) =>
  JSON.stringify({
    user: { id, email: `${id}@example.com`, emailVerified: true, name: id },
    session: { id: 's1', userId: id, expiresAt: '2026-01-15T09:00:00.000Z' },
  });

/** A cookie jar and a server that knows the sign-in "anna-1" as Anna and "ben-1" as Ben. */
function setup(value: string | null = 'anna-1') {
  const jar = {
    cookies: [
      { name: 'theme', value: 'dark' },
      ...(value === null ? [] : [{ name: COOKIE, value }]),
    ] as CookieLike[],
    signIn(next: string | null) {
      jar.cookies = jar.cookies.filter((cookie) => cookie.name !== COOKIE);
      if (next !== null) jar.cookies.push({ name: COOKIE, value: next });
    },
  };
  const getSession = vi.fn(async (cookies: string) => {
    const owner = /anna|ben/.exec(cookies)?.[0];
    return { status: 200, body: owner ? sessionBody(owner) : 'null' };
  });
  const account = createAccount({
    cookieName: COOKIE,
    getCookies: async () => [...jar.cookies],
    getSession,
    hash: (text) => `hash of ${text}`,
    now: () => NOW,
  });
  return { account, jar, getSession };
}

describe('createAccount', () => {
  it('ties the account to the exact cookies the server was asked with', async () => {
    const { account, getSession } = setup();
    const check = await account.check();
    expect(check).toEqual({
      kind: 'signed-in',
      cookies: `theme=dark; ${COOKIE}=anna-1`,
      owner: {
        id: 'anna',
        cookieHash: 'hash of anna-1',
        sessionExpiresAt: Date.parse('2026-01-15T09:00:00Z'),
        confirmedAt: NOW,
      },
    });
    expect(getSession).toHaveBeenCalledExactlyOnceWith(
      `theme=dark; ${COOKIE}=anna-1`,
    );
  });

  // The answer belongs to the old sign-in. Taking it would show Anna's notes to Ben, or send
  // Ben's changes as Anna.
  it.each([
    ['another account', 'ben-1'],
    ['nobody', null],
  ])(
    'does not trust an answer when the sign-in changed to %s meanwhile',
    async (_who, next) => {
      const { account, jar, getSession } = setup();
      getSession.mockImplementationOnce(async () => {
        jar.signIn(next);
        return { status: 200, body: sessionBody('anna') };
      });
      expect(await account.check()).toEqual({ kind: 'unknown' });
    },
  );

  it('does not call a new sign-in signed out because the old one had ended', async () => {
    const { account, jar, getSession } = setup();
    getSession.mockImplementationOnce(async () => {
      jar.signIn('anna-2');
      return { status: 200, body: 'null' };
    });
    expect(await account.check()).toEqual({ kind: 'unknown' });
    expect(await account.check()).toMatchObject({
      kind: 'signed-in',
      owner: { id: 'anna', cookieHash: 'hash of anna-2' },
    });
  });

  it('is signed out only when Notesploy says so or the cookie is gone', async () => {
    const { account, jar, getSession } = setup();
    getSession.mockResolvedValueOnce({ status: 200, body: 'null' });
    expect(await account.check()).toEqual({ kind: 'signed-out' });

    jar.signIn(null);
    getSession.mockClear();
    expect(await account.check()).toEqual({ kind: 'signed-out' });
    expect(getSession).not.toHaveBeenCalled();
    expect(await account.cookieHash()).toBeNull();
  });

  it('learns nothing when Notesploy cannot be reached', async () => {
    const { account, getSession } = setup();
    getSession.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await account.check()).toEqual({ kind: 'unknown' });
  });

  // Treating one of these as "signed out" would delete the copy.
  it.each([401, 403, 429, 500, 503])(
    'learns nothing from status %d, even with a clear body',
    async (status) => {
      const { account, getSession } = setup();
      getSession.mockResolvedValueOnce({ status, body: 'null' });
      expect(await account.check()).toEqual({ kind: 'unknown' });
    },
  );

  it.each([
    ['nothing', ''],
    ['a hotel sign-in page', '<!DOCTYPE html><title>Welcome</title>'],
    ['cut off JSON', sessionBody('anna').slice(0, 60)],
    ['another JSON object', '{"ok":true}'],
    ['a list', '[]'],
    ['a text', '"signed in"'],
    ['false', 'false'],
    ['a number', '0'],
    ['no user', '{"user":null,"session":{"expiresAt":"2026-01-15"}}'],
    ['an empty id', '{"user":{"id":""},"session":{"expiresAt":"2026-01-15"}}'],
    [
      'a number as id',
      '{"user":{"id":7},"session":{"expiresAt":"2026-01-15"}}',
    ],
    ['no session', '{"user":{"id":"anna"}}'],
    ['no end', '{"user":{"id":"anna"},"session":{}}'],
    ['a broken end', '{"user":{"id":"anna"},"session":{"expiresAt":"soon"}}'],
  ])('learns nothing from %s', async (_what, body) => {
    const { account, getSession } = setup();
    getSession.mockResolvedValueOnce({ status: 200, body });
    expect(await account.check()).toEqual({ kind: 'unknown' });
  });

  it('is not confused by a cookie with a similar name', async () => {
    const { account, jar } = setup(null);
    jar.cookies.push({ name: 'notesploy-session', value: 'anna-1' });
    expect(await account.check()).toEqual({ kind: 'signed-out' });
  });
});

describe('mayRead', () => {
  const owner: CopyOwner = {
    id: 'anna',
    cookieHash: 'anna-1',
    sessionExpiresAt: NOW + 5 * DAY,
    confirmedAt: NOW,
  };

  it('shows nothing when nobody has been confirmed', () => {
    expect(mayRead(undefined, null, NOW)).toBe(false);
    expect(mayRead(undefined, 'anna-1', NOW)).toBe(false);
  });

  it('shows the copy to the sign-in it was confirmed with, for 30 days', () => {
    expect(mayRead(owner, 'anna-1', NOW)).toBe(true);
    expect(mayRead(owner, 'anna-1', NOW + OFFLINE_READING_MS)).toBe(true);
    expect(mayRead(owner, 'anna-1', NOW + OFFLINE_READING_MS + 1)).toBe(false);
  });

  it('hides the copy from any other sign-in, also after the session has ended', () => {
    expect(mayRead(owner, 'ben-1', NOW)).toBe(false);
    expect(mayRead(owner, 'ben-1', NOW + 6 * DAY)).toBe(false);
  });

  it('tells a session that ran out from one that was ended', () => {
    // Without a cookie before the end of the session, someone signed out.
    expect(mayRead(owner, null, NOW + 5 * DAY - 1)).toBe(false);
    expect(mayRead(owner, null, NOW + 5 * DAY)).toBe(true);
    expect(mayRead(owner, null, NOW + 31 * DAY)).toBe(false);
  });
});
