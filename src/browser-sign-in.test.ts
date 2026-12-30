import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  BROWSER_SIGN_IN_TTL_MS,
  createBrowserSignIn,
  type BrowserSignInDeps,
  type ExchangeRequestInit,
  type SessionCookie,
} from './browser-sign-in';

const ORIGIN = 'https://app.notesploy.test';
const CODE = 'c'.repeat(43);
const TOKEN = `np1.${'T'.repeat(43)}`;
const RETRY = `${ORIGIN}/login?desktop_sign_in=retry`;
const HOUR_MS = 60 * 60_000;

function harness(overrides: Partial<BrowserSignInDeps> = {}) {
  let now = 1_700_000_000_000;
  let counter = 1;
  const mocks = {
    randomBytes: vi.fn((size: number) => new Uint8Array(size).fill(counter++)),
    sha256: vi.fn(
      (data: Uint8Array) =>
        new Uint8Array(createHash('sha256').update(data).digest()),
    ),
    now: vi.fn(() => now),
    openExternal: vi.fn(async (_url: string) => {}),
    fetch: vi.fn(async (_url: string, _init: ExchangeRequestInit) => ({
      status: 200,
      json: async () => ({
        sessionToken: TOKEN,
        expiresAt: new Date(now + HOUR_MS).toISOString(),
      }),
    })),
    setSessionCookie: vi.fn(async (_cookie: SessionCookie) => {}),
    loadApp: vi.fn((_url: string) => {}),
    onAccepted: vi.fn(),
    isSignInPage: vi.fn(() => false),
    log: vi.fn((_message: string) => {}),
  };
  // Spies are kept typed so tests can read .mock.calls; overrides replace them for one test.
  const deps = { appOrigin: ORIGIN, ...mocks, ...overrides } as typeof mocks &
    BrowserSignInDeps;
  return {
    deps,
    signIn: createBrowserSignIn(deps),
    advance(ms: number) {
      now += ms;
    },
  };
}

/** The sign-in page URL the browser was sent to, as a parsed URL. */
function openedUrl(deps: { openExternal: { mock: { calls: unknown[][] } } }) {
  const calls = deps.openExternal.mock.calls;
  return new URL(String(calls[calls.length - 1][0]));
}

function exchangeCall(deps: { fetch: { mock: { calls: unknown[][] } } }): {
  url: string;
  init: ExchangeRequestInit;
} {
  const calls = deps.fetch.mock.calls;
  const [url, init] = calls[calls.length - 1] as [string, ExchangeRequestInit];
  return { url, init };
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

describe('browser sign-in start', () => {
  it('opens the system browser at the native sign-in page with the challenge', async () => {
    const h = harness();
    await expect(h.signIn.start('google')).resolves.toEqual({ ok: true });

    const url = openedUrl(h.deps);
    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe('/auth/native');
    expect(url.searchParams.get('provider')).toBe('google');
    expect(url.searchParams.get('client')).toBe('desktop');
    expect(url.searchParams.get('challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The verifier never leaves the main process.
    expect([...url.searchParams.keys()].sort()).toEqual([
      'challenge',
      'client',
      'provider',
    ]);
  });

  it('accepts apple and rejects any other provider without opening a browser', async () => {
    const h = harness();
    await expect(h.signIn.start('apple')).resolves.toEqual({ ok: true });
    expect(openedUrl(h.deps).searchParams.get('provider')).toBe('apple');

    for (const bad of ['github', '', undefined, 42, null]) {
      await expect(h.signIn.start(bad)).resolves.toEqual({
        ok: false,
        error: 'NOT_ALLOWED',
      });
    }
    expect(h.deps.openExternal).toHaveBeenCalledTimes(1);
  });

  it('is unavailable on a non-https app origin and says so in the dev log', async () => {
    const h = harness({ appOrigin: 'http://localhost:5173' });
    await expect(h.signIn.start('google')).resolves.toEqual({
      ok: false,
      error: 'UNAVAILABLE',
    });
    expect(h.deps.openExternal).not.toHaveBeenCalled();
    expect(h.deps.log).toHaveBeenCalledWith(expect.stringContaining('https'));
  });

  it('reports UNAVAILABLE when the browser cannot be opened and drops the attempt', async () => {
    const h = harness({
      openExternal: vi.fn(async () => {
        throw new Error('no handler');
      }),
    });
    await expect(h.signIn.start('google')).resolves.toEqual({
      ok: false,
      error: 'UNAVAILABLE',
    });
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).not.toHaveBeenCalled();
  });
});

describe('pending attempt', () => {
  it('replaces the attempt when a new sign-in starts', async () => {
    const h = harness();
    await h.signIn.start('google');
    const first = openedUrl(h.deps).searchParams.get('challenge');
    await h.signIn.start('apple');
    const second = openedUrl(h.deps).searchParams.get('challenge');
    expect(second).not.toBe(first);

    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).toHaveBeenCalledTimes(1);
    const { init } = exchangeCall(h.deps);
    const verifier = JSON.parse(init.body).verifier as string;
    expect(
      base64url(new Uint8Array(createHash('sha256').update(verifier).digest())),
    ).toBe(second);
  });

  it('expires ten minutes after the start', async () => {
    const h = harness();
    await h.signIn.start('google');
    h.advance(BROWSER_SIGN_IN_TTL_MS);
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).not.toHaveBeenCalled();
    expect(h.deps.loadApp).not.toHaveBeenCalled();
  });

  it('still accepts a code one millisecond before expiry', async () => {
    const h = harness();
    await h.signIn.start('google');
    h.advance(BROWSER_SIGN_IN_TTL_MS - 1);
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).toHaveBeenCalledTimes(1);
  });

  it('ignores a code when no sign-in is pending', async () => {
    const h = harness();
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).not.toHaveBeenCalled();
    expect(h.deps.setSessionCookie).not.toHaveBeenCalled();
    expect(h.deps.loadApp).not.toHaveBeenCalled();
  });

  it('ignores a malformed code and keeps the attempt for a valid one', async () => {
    const h = harness();
    await h.signIn.start('google');
    await h.signIn.handleAuthCode('short');
    await h.signIn.handleAuthCode(42);
    expect(h.deps.fetch).not.toHaveBeenCalled();
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).toHaveBeenCalledTimes(1);
  });

  it('forgets the attempt on cancel', async () => {
    const h = harness();
    await h.signIn.start('google');
    h.signIn.cancel();
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).not.toHaveBeenCalled();
  });

  it('consumes the code once', async () => {
    const h = harness();
    await h.signIn.start('google');
    await h.signIn.handleAuthCode(CODE);
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).toHaveBeenCalledTimes(1);
    expect(h.deps.loadApp).toHaveBeenCalledTimes(1);
  });
});

describe('what the page hears', () => {
  it('is told at once that the browser has done its part', async () => {
    const h = harness();
    h.deps.onAccepted.mockImplementation(() => {
      expect(h.deps.fetch).not.toHaveBeenCalled();
    });
    await h.signIn.start('google');
    expect(h.deps.onAccepted).not.toHaveBeenCalled();
    await h.signIn.handleAuthCode(CODE);
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.onAccepted).toHaveBeenCalledTimes(1);
  });

  it('asks to start over on the sign-in page when nothing waits for the code', async () => {
    const h = harness();
    h.deps.isSignInPage.mockReturnValue(true);
    // The app was quit and opened again while the user was in the browser.
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.loadApp.mock.calls).toEqual([[RETRY]]);
    expect(h.deps.onAccepted).not.toHaveBeenCalled();
  });

  it('does the same for a code that arrives too late', async () => {
    const h = harness();
    h.deps.isSignInPage.mockReturnValue(true);
    await h.signIn.start('google');
    h.advance(BROWSER_SIGN_IN_TTL_MS);
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.loadApp.mock.calls).toEqual([[RETRY]]);
    expect(h.deps.fetch).not.toHaveBeenCalled();
  });

  it('is not sent back when the browser hands over the same link twice', async () => {
    const h = harness();
    // The sign-in page is still there while the app loads.
    h.deps.isSignInPage.mockReturnValue(true);
    await h.signIn.start('google');
    await h.signIn.handleAuthCode(CODE);
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.loadApp.mock.calls).toEqual([[`${ORIGIN}/`]]);
  });
});

describe('cancelling while the code is exchanged', () => {
  it.each([200, 500])('uses no answer, whatever it is (%i)', async (status) => {
    const h = harness();
    await h.signIn.start('google');
    h.deps.fetch.mockImplementationOnce(async () => {
      h.signIn.cancel();
      return {
        status,
        json: async () => ({
          sessionToken: TOKEN,
          expiresAt: new Date(h.deps.now() + HOUR_MS).toISOString(),
        }),
      };
    });
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.setSessionCookie).not.toHaveBeenCalled();
    expect(h.deps.loadApp).not.toHaveBeenCalled();
  });
});

describe('exchange request', () => {
  it('sends the code and verifier as JSON with the desktop header and no Origin or cookies', async () => {
    const h = harness();
    await h.signIn.start('google');
    await h.signIn.handleAuthCode(CODE);

    const { url, init } = exchangeCall(h.deps);
    expect(url).toBe(`${ORIGIN}/api/auth/native/exchange`);
    expect(init.method).toBe('POST');
    const headerNames = Object.keys(init.headers).map((name) =>
      name.toLowerCase(),
    );
    expect(headerNames).not.toContain('origin');
    expect(headerNames).not.toContain('cookie');
    // The verifier must not follow a redirect to another host.
    expect(init.redirect).toBe('error');
    expect(init.headers['X-Notesploy-Client']).toBe('desktop');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(Object.keys(JSON.parse(init.body)).sort()).toEqual([
      'code',
      'verifier',
    ]);
    expect(JSON.parse(init.body).code).toBe(CODE);
    expect(JSON.parse(init.body).verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('successful exchange', () => {
  it('writes the session cookie before loading the app', async () => {
    const h = harness();
    await h.signIn.start('google');
    await h.signIn.handleAuthCode(CODE);

    expect(h.deps.setSessionCookie).toHaveBeenCalledTimes(1);
    const cookie = h.deps.setSessionCookie.mock.calls[0][0];
    expect(cookie).toEqual({
      url: `${ORIGIN}/`,
      name: '__Host-notesploy-session',
      value: TOKEN,
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      expirationDate: Math.floor((h.deps.now() + HOUR_MS) / 1000),
    });
    expect(cookie).not.toHaveProperty('domain');
    expect(h.deps.setSessionCookie.mock.invocationCallOrder[0]).toBeLessThan(
      h.deps.loadApp.mock.invocationCallOrder[0],
    );
    expect(h.deps.loadApp).toHaveBeenCalledWith(`${ORIGIN}/`);
    expect(h.deps.loadApp).not.toHaveBeenCalledWith(RETRY);
  });

  it.each([
    [true, '/?new=1'],
    [false, '/'],
    [undefined, '/'],
    ['true', '/'],
  ])(
    'opens the setup screens only for a new account (%j)',
    async (created, path) => {
      const h = harness();
      h.deps.fetch.mockImplementationOnce(async () => ({
        status: 200,
        json: async () => ({
          sessionToken: TOKEN,
          expiresAt: new Date(h.deps.now() + HOUR_MS).toISOString(),
          created,
        }),
      }));
      await h.signIn.start('google');
      await h.signIn.handleAuthCode(CODE);
      expect(h.deps.loadApp.mock.calls).toEqual([[ORIGIN + path]]);
    },
  );

  it('takes the cookie expiry from the server, in whole seconds', async () => {
    const expiresAt = '2030-01-02T03:04:05.678Z';
    const h = harness({
      fetch: vi.fn(async () => ({
        status: 200,
        json: async () => ({ sessionToken: TOKEN, expiresAt }),
      })),
    });
    await h.signIn.start('apple');
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.setSessionCookie.mock.calls[0][0].expirationDate).toBe(
      Math.floor(Date.parse(expiresAt) / 1000),
    );
  });
});

describe('failed exchange', () => {
  const badResponses: Array<[string, Partial<BrowserSignInDeps>]> = [
    [
      'HTTP 401',
      {
        fetch: vi.fn(async () => ({
          status: 401,
          json: async () => ({ error: 'UNAUTHORIZED' }),
        })),
      },
    ],
    [
      'a redirect that was not followed',
      {
        fetch: vi.fn(async () => ({
          status: 307,
          json: async () => ({}),
        })),
      },
    ],
    [
      'a token of the wrong shape',
      {
        fetch: vi.fn(async () => ({
          status: 200,
          json: async () => ({
            sessionToken: 'np2.' + 'T'.repeat(43),
            expiresAt: new Date(Date.now() + HOUR_MS).toISOString(),
          }),
        })),
      },
    ],
    [
      'an expiry in the past',
      {
        fetch: vi.fn(async () => ({
          status: 200,
          json: async () => ({
            sessionToken: TOKEN,
            expiresAt: '2001-01-01T00:00:00.000Z',
          }),
        })),
      },
    ],
    [
      'an expiry that is not a date',
      {
        fetch: vi.fn(async () => ({
          status: 200,
          json: async () => ({ sessionToken: TOKEN, expiresAt: 'soon' }),
        })),
      },
    ],
    [
      'a body that is not JSON',
      {
        fetch: vi.fn(async () => ({
          status: 200,
          json: async () => {
            throw new SyntaxError('bad json');
          },
        })),
      },
    ],
    [
      'a network error',
      {
        fetch: vi.fn(async () => {
          throw new TypeError('fetch failed');
        }),
      },
    ],
  ];

  for (const [label, overrides] of badResponses) {
    it(`loads the retry page for ${label}`, async () => {
      const h = harness(overrides);
      await h.signIn.start('google');
      await h.signIn.handleAuthCode(CODE);
      expect(h.deps.setSessionCookie).not.toHaveBeenCalled();
      expect(h.deps.loadApp).toHaveBeenCalledTimes(1);
      expect(h.deps.loadApp).toHaveBeenCalledWith(RETRY);
    });
  }

  it('loads the retry page when the cookie cannot be set', async () => {
    const h = harness({
      setSessionCookie: vi.fn(async () => {
        throw new Error('cookie rejected');
      }),
    });
    await h.signIn.start('google');
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.loadApp).toHaveBeenCalledWith(RETRY);
    expect(h.deps.loadApp).not.toHaveBeenCalledWith(`${ORIGIN}/`);
  });

  it('does not retry the same code after a failure', async () => {
    const h = harness({
      fetch: vi.fn(async () => ({
        status: 401,
        json: async () => ({}),
      })),
    });
    await h.signIn.start('google');
    await h.signIn.handleAuthCode(CODE);
    await h.signIn.handleAuthCode(CODE);
    expect(h.deps.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('secrets stay out of the log', () => {
  it('never logs the code, verifier or token on success or failure', async () => {
    const success = harness();
    await success.signIn.start('google');
    await success.signIn.handleAuthCode(CODE);
    const verifier = JSON.parse(exchangeCall(success.deps).init.body)
      .verifier as string;

    const failure = harness({
      fetch: vi.fn(async () => ({
        status: 500,
        json: async () => ({ sessionToken: TOKEN }),
      })),
    });
    await failure.signIn.start('apple');
    await failure.signIn.handleAuthCode(CODE);

    const logged = [
      ...success.deps.log.mock.calls,
      ...failure.deps.log.mock.calls,
    ]
      .map((call) => String(call[0]))
      .join('\n');
    for (const secret of [CODE, verifier, TOKEN]) {
      expect(logged).not.toContain(secret);
    }
  });
});
