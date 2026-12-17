import { describe, expect, it, vi } from 'vitest';
import {
  createBrowserSignInIpc,
  type BrowserSignInEventLike,
} from './browser-sign-in-ipc';

const ORIGIN = 'https://app.notesploy.test';

function event(
  url = `${ORIGIN}/login`,
  topLevel = true,
): BrowserSignInEventLike {
  return { senderFrame: { url, parent: topLevel ? null : { url } } };
}

function setup() {
  const start = vi.fn(async (_provider: 'google' | 'apple') => ({
    ok: true as const,
  }));
  const cancel = vi.fn();
  const ipc = createBrowserSignInIpc({ appOrigin: ORIGIN, start, cancel });
  return { ipc, start, cancel };
}

describe('browser sign-in IPC start', () => {
  it('starts a google or apple sign-in from the top-level app frame', async () => {
    const { ipc, start } = setup();
    await expect(ipc.start(event(), 'google')).resolves.toEqual({ ok: true });
    await expect(ipc.start(event(), 'apple')).resolves.toEqual({ ok: true });
    expect(start.mock.calls).toEqual([['google'], ['apple']]);
  });

  it('refuses a call with no sender frame', async () => {
    const { ipc, start } = setup();
    await expect(ipc.start({ senderFrame: null }, 'google')).resolves.toEqual({
      ok: false,
      error: 'NOT_ALLOWED',
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('refuses a call from a subframe of the app origin', async () => {
    const { ipc, start } = setup();
    await expect(
      ipc.start(event(`${ORIGIN}/login`, false), 'google'),
    ).resolves.toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(start).not.toHaveBeenCalled();
  });

  it('refuses a top-level frame on another origin', async () => {
    const { ipc, start } = setup();
    await expect(
      ipc.start(event('https://evil.example/login'), 'google'),
    ).resolves.toEqual({ ok: false, error: 'NOT_ALLOWED' });
    await expect(
      ipc.start(event('http://app.notesploy.test/login'), 'google'),
    ).resolves.toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(start).not.toHaveBeenCalled();
  });

  it('refuses any provider other than google or apple', async () => {
    const { ipc, start } = setup();
    for (const bad of ['github', 'GOOGLE', '', undefined, null, 1, {}]) {
      await expect(ipc.start(event(), bad)).resolves.toEqual({
        ok: false,
        error: 'NOT_ALLOWED',
      });
    }
    expect(start).not.toHaveBeenCalled();
  });

  it('passes through UNAVAILABLE from the sign-in core', async () => {
    const start = vi.fn(async () => ({
      ok: false as const,
      error: 'UNAVAILABLE' as const,
    }));
    const ipc = createBrowserSignInIpc({
      appOrigin: ORIGIN,
      start,
      cancel: vi.fn(),
    });
    await expect(ipc.start(event(), 'google')).resolves.toEqual({
      ok: false,
      error: 'UNAVAILABLE',
    });
  });
});

describe('browser sign-in IPC cancel', () => {
  it('cancels from the top-level app frame', () => {
    const { ipc, cancel } = setup();
    ipc.cancel(event());
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('ignores a cancel from a subframe or another origin', () => {
    const { ipc, cancel } = setup();
    ipc.cancel(event(`${ORIGIN}/login`, false));
    ipc.cancel(event('https://evil.example/'));
    ipc.cancel({ senderFrame: null });
    expect(cancel).not.toHaveBeenCalled();
  });
});
