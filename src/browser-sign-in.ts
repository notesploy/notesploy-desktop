// Desktop side of Google and Apple sign-in. The system browser completes the sign-in on the web
// app and hands back a one-time code through notesploy-desktop://auth?code=... This module keeps
// the PKCE verifier of the one attempt in flight, trades the code for a session token, and installs
// the token as the web session cookie. It is Electron-free: main.ts injects every side effect.
//
// Secrets: the code, the verifier and the session token are never logged or returned to a caller.

export type BrowserSignInProvider = 'google' | 'apple';
export type BrowserSignInError = 'NOT_ALLOWED' | 'BUSY' | 'UNAVAILABLE';
export type BrowserSignInStartResult =
  | { ok: true }
  | { ok: false; error: BrowserSignInError };

/** How long a started sign-in may wait for its deep link. */
export const BROWSER_SIGN_IN_TTL_MS = 10 * 60_000;
const EXCHANGE_TIMEOUT_MS = 15_000;
const VERIFIER_BYTES = 32;
// Authorization codes are 32 random bytes, base64url-encoded without padding: 43 characters.
const AUTH_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
// Same shape the API issues for app session tokens (notesploy-api, security/store.ts appTokenFormat).
const SESSION_TOKEN_PATTERN = /^np1\.[A-Za-z0-9_-]{43}$/;
export const SESSION_COOKIE_NAME = '__Host-notesploy-session';

/** The subset of Electron's cookie details used for the session cookie. */
export interface SessionCookie {
  url: string;
  name: string;
  value: string;
  secure: true;
  httpOnly: true;
  sameSite: 'lax';
  path: '/';
  expirationDate: number;
}

export interface ExchangeRequestInit {
  method: 'POST';
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
  // A followed redirect could resend the code and verifier to another host, so any redirect fails.
  redirect: 'error';
}

export interface ExchangeResponse {
  readonly status: number;
  json(): Promise<unknown>;
}

export interface BrowserSignInDeps {
  appOrigin: string;
  randomBytes(size: number): Uint8Array;
  sha256(data: Uint8Array): Uint8Array;
  now(): number;
  openExternal(url: string): Promise<void>;
  fetch(url: string, init: ExchangeRequestInit): Promise<ExchangeResponse>;
  setSessionCookie(cookie: SessionCookie): Promise<void>;
  loadApp(url: string): void;
  log(message: string): void;
}

export interface BrowserSignIn {
  start(provider: unknown): Promise<BrowserSignInStartResult>;
  cancel(): void;
  handleAuthCode(code: unknown): Promise<void>;
}

interface PendingAttempt {
  verifier: string;
  expiresAt: number;
}

/** The exchange answered, but not with 200. The status is safe to log; the body is never read. */
class ExchangeStatusError extends Error {
  constructor(readonly status: number) {
    super('exchange did not return 200');
    this.name = 'ExchangeStatusError';
  }
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function isProvider(value: unknown): value is BrowserSignInProvider {
  return value === 'google' || value === 'apple';
}

/** Builds the cookie exactly as the web app expects it: __Host- prefix, Secure, HttpOnly, Lax. */
export function sessionCookieFor(
  appOrigin: string,
  value: string,
  expiresAt: Date,
): SessionCookie {
  return {
    url: `${appOrigin}/`,
    name: SESSION_COOKIE_NAME,
    value,
    secure: true,
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    expirationDate: Math.floor(expiresAt.getTime() / 1000),
  };
}

function parseSession(
  body: unknown,
  now: number,
): { token: string; expiresAt: Date } {
  if (typeof body !== 'object' || body === null) {
    throw new TypeError('exchange body is not an object');
  }
  const { sessionToken, expiresAt } = body as Record<string, unknown>;
  if (
    typeof sessionToken !== 'string' ||
    !SESSION_TOKEN_PATTERN.test(sessionToken)
  ) {
    throw new TypeError('exchange token has the wrong shape');
  }
  if (typeof expiresAt !== 'string') {
    throw new TypeError('exchange expiry is missing');
  }
  const time = Date.parse(expiresAt);
  if (!Number.isFinite(time) || time <= now) {
    throw new RangeError('exchange expiry is not in the future');
  }
  return { token: sessionToken, expiresAt: new Date(time) };
}

export function createBrowserSignIn(deps: BrowserSignInDeps): BrowserSignIn {
  // Only one attempt exists at a time. A new start replaces it, and a code is consumed once.
  let pending: PendingAttempt | undefined;
  const origin = deps.appOrigin;
  const secureOrigin = new URL(origin).protocol === 'https:';
  const retryUrl = new URL('/login?desktop_sign_in=retry', origin).href;

  function isExpired(attempt: PendingAttempt): boolean {
    return deps.now() >= attempt.expiresAt;
  }

  return {
    async start(provider) {
      if (!isProvider(provider)) return { ok: false, error: 'NOT_ALLOWED' };
      // The __Host- session cookie needs https, so sign-in cannot finish on a local http origin.
      if (!secureOrigin) {
        deps.log(
          'Browser sign-in needs an https app origin, so it is unavailable here.',
        );
        return { ok: false, error: 'UNAVAILABLE' };
      }

      const verifier = base64url(deps.randomBytes(VERIFIER_BYTES));
      const challenge = base64url(
        deps.sha256(new TextEncoder().encode(verifier)),
      );
      const attempt: PendingAttempt = {
        verifier,
        expiresAt: deps.now() + BROWSER_SIGN_IN_TTL_MS,
      };
      pending = attempt;

      const url = new URL('/auth/native', origin);
      url.searchParams.set('provider', provider);
      url.searchParams.set('challenge', challenge);
      url.searchParams.set('client', 'desktop');
      try {
        await deps.openExternal(url.href);
      } catch {
        if (pending === attempt) pending = undefined;
        deps.log('Could not open the browser for sign-in.');
        return { ok: false, error: 'UNAVAILABLE' };
      }
      return { ok: true };
    },

    cancel() {
      pending = undefined;
    },

    async handleAuthCode(code) {
      // A malformed code is not an exchange; it leaves the pending attempt alone.
      if (typeof code !== 'string' || !AUTH_CODE_PATTERN.test(code)) return;
      const attempt = pending;
      if (!attempt) {
        deps.log('Ignored a sign-in link that no sign-in was waiting for.');
        return;
      }
      // Consumed before any await, so a second delivery of the same code is ignored.
      pending = undefined;
      if (isExpired(attempt)) {
        deps.log('Ignored a sign-in link that arrived after it expired.');
        return;
      }

      try {
        // No Origin and no cookies: the API accepts this header-marked POST for the exchange only.
        const response = await deps.fetch(
          new URL('/api/auth/native/exchange', origin).href,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Notesploy-Client': 'desktop',
            },
            body: JSON.stringify({ code, verifier: attempt.verifier }),
            signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
            redirect: 'error',
          },
        );
        if (response.status !== 200) {
          throw new ExchangeStatusError(response.status);
        }
        const session = parseSession(await response.json(), deps.now());
        await deps.setSessionCookie(
          sessionCookieFor(origin, session.token, session.expiresAt),
        );
      } catch (error) {
        // Only the error type or the HTTP status is logged: messages and values could carry the
        // code or token.
        const kind =
          error instanceof ExchangeStatusError
            ? `HTTP ${error.status}`
            : error instanceof Error
              ? error.name
              : 'unknown error';
        deps.log(`Desktop sign-in did not finish (${kind}).`);
        deps.loadApp(retryUrl);
        return;
      }
      deps.loadApp(new URL('/', origin).href);
    },
  };
}
