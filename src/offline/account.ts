import type { CopyOwner } from './local-copy';

// Who is signed in, and whether the local copy may be shown to them. The session cookie is the
// only sign-in state the shell can see; GET /api/auth/get-session says who it belongs to.

export interface CookieLike {
  name: string;
  value: string;
}

export type AccountCheck =
  /** `cookies` is the header the server checked. Use it for every request made for this account. */
  | { kind: 'signed-in'; owner: CopyOwner; cookies: string }
  | { kind: 'signed-out' }
  /** No usable answer: offline, a server fault, or the cookie changed meanwhile. Changes nothing. */
  | { kind: 'unknown' };

export interface AccountDeps {
  cookieName: string;
  getCookies(): Promise<CookieLike[]>;
  /** Asks the server with exactly these cookies. Rejects when it cannot be reached. */
  getSession(cookies: string): Promise<{ status: number; body: string }>;
  hash(value: string): string;
  now(): number;
}

/** A session that ran out while the computer was offline may still read its own copy this long. */
export const OFFLINE_READING_MS = 30 * 24 * 60 * 60_000;

export function parseSession(
  body: string,
): { userId: string; expiresAt: number } | null | undefined {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    // Not from Notesploy: a hotel sign-in page or an error page on the way.
    return undefined;
  }
  if (data === null) return null;
  const { user, session } = data as {
    user?: { id?: unknown };
    session?: { expiresAt?: unknown };
  };
  const expiresAt = Date.parse(String(session?.expiresAt));
  if (typeof user?.id !== 'string' || user.id === '') return undefined;
  if (!Number.isFinite(expiresAt)) return undefined;
  return { userId: user.id, expiresAt };
}

export function createAccount(deps: AccountDeps) {
  async function read() {
    const all = await deps.getCookies();
    const session = all.find((cookie) => cookie.name === deps.cookieName);
    return {
      header: all.map(({ name, value }) => `${name}=${value}`).join('; '),
      hash: session ? deps.hash(session.value) : null,
    };
  }

  return {
    /** Hash of the current session cookie, or null when there is none. */
    cookieHash: async () => (await read()).hash,

    async check(): Promise<AccountCheck> {
      const before = await read();
      if (before.hash === null) return { kind: 'signed-out' };
      let answer: { status: number; body: string };
      try {
        answer = await deps.getSession(before.header);
      } catch {
        return { kind: 'unknown' };
      }
      if (answer.status !== 200) return { kind: 'unknown' };
      const session = parseSession(answer.body);
      if (session === undefined) return { kind: 'unknown' };
      // Someone signed in or out while the server was answering.
      if ((await read()).hash !== before.hash) return { kind: 'unknown' };
      if (session === null) return { kind: 'signed-out' };
      return {
        kind: 'signed-in',
        cookies: before.header,
        owner: {
          id: session.userId,
          cookieHash: before.hash,
          sessionExpiresAt: session.expiresAt,
          confirmedAt: deps.now(),
        },
      };
    },
  };
}

export type Account = ReturnType<typeof createAccount>;

/**
 * Whether the copy may be shown without asking the server. The cookie must be the one the copy was
 * confirmed with. When it is gone, only a session that simply ran out of time still counts.
 */
export function mayRead(
  owner: CopyOwner | undefined,
  cookieHash: string | null,
  now: number,
): boolean {
  // The server has said once that this sign-in was ended. It takes a new answer to undo that.
  if (!owner || owner.endedAt !== undefined) return false;
  if (now - owner.confirmedAt > OFFLINE_READING_MS) return false;
  if (cookieHash === null) return now >= owner.sessionExpiresAt;
  return cookieHash === owner.cookieHash;
}
