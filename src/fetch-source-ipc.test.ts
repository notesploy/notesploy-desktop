import { describe, expect, it, vi } from 'vitest';
import type { SourceFetchResult } from './fetch-source';
import {
  createFetchSourceHandler,
  type FetchSourceEventLike,
} from './fetch-source-ipc';

const ORIGIN = 'https://app.notesploy.test';
const OK: SourceFetchResult = {
  ok: true,
  kind: 'page',
  finalUrl: 'https://v2ex.com/',
  html: 'x',
};

function event(
  url = `${ORIGIN}/notes`,
  sameFrame = true,
): FetchSourceEventLike {
  return { senderFrame: { url, parent: sameFrame ? null : { url } } };
}

function deferred() {
  let resolve!: (value: SourceFetchResult) => void;
  const promise = new Promise<SourceFetchResult>((r) => (resolve = r));
  return { promise, resolve };
}

describe('createFetchSourceHandler', () => {
  it('runs a valid request from the app main frame', async () => {
    const run = vi.fn(async () => OK);
    const handler = createFetchSourceHandler({ appOrigin: ORIGIN, run });
    expect(await handler(event(), 'https://v2ex.com/', 'page')).toEqual(OK);
    expect(run).toHaveBeenCalledWith('https://v2ex.com/', 'page');
  });

  it('rejects a foreign origin, a subframe and a missing frame', async () => {
    const run = vi.fn(async () => OK);
    const handler = createFetchSourceHandler({ appOrigin: ORIGIN, run });
    const denied = { ok: false, error: 'NOT_ALLOWED' };
    expect(
      await handler(event('https://evil.test/'), 'https://v2ex.com/', 'page'),
    ).toEqual(denied);
    expect(
      await handler(event(undefined, false), 'https://v2ex.com/', 'page'),
    ).toEqual(denied);
    expect(
      await handler({ senderFrame: null }, 'https://v2ex.com/', 'page'),
    ).toEqual(denied);
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects invalid arguments', async () => {
    const run = vi.fn(async () => OK);
    const handler = createFetchSourceHandler({ appOrigin: ORIGIN, run });
    const denied = { ok: false, error: 'NOT_ALLOWED' };
    expect(await handler(event(), 42, 'page')).toEqual(denied);
    expect(await handler(event(), 'https://v2ex.com/', 'image')).toEqual(
      denied,
    );
    expect(await handler(event(), 'https://v2ex.com/', undefined)).toEqual(
      denied,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('returns BUSY beyond two in flight, then recovers', async () => {
    const pending = [deferred(), deferred()];
    let i = 0;
    const run = vi.fn(() => pending[i++]?.promise ?? Promise.resolve(OK));
    const handler = createFetchSourceHandler({ appOrigin: ORIGIN, run });
    const a = handler(event(), 'https://v2ex.com/a', 'page');
    const b = handler(event(), 'https://v2ex.com/b', 'page');
    expect(await handler(event(), 'https://v2ex.com/c', 'page')).toEqual({
      ok: false,
      error: 'BUSY',
    });
    expect(run).toHaveBeenCalledTimes(2);
    pending[0].resolve(OK);
    await a;
    expect(await handler(event(), 'https://v2ex.com/d', 'page')).toEqual(OK);
    pending[1].resolve(OK);
    await b;
  });

  it('returns BUSY beyond ten per rolling minute', async () => {
    let time = 0;
    const run = vi.fn(async () => OK);
    const handler = createFetchSourceHandler({
      appOrigin: ORIGIN,
      run,
      now: () => time,
    });
    for (let n = 0; n < 10; n += 1) {
      time += 1000;
      expect(await handler(event(), 'https://v2ex.com/', 'page')).toEqual(OK);
    }
    time += 1000;
    expect(await handler(event(), 'https://v2ex.com/', 'page')).toEqual({
      ok: false,
      error: 'BUSY',
    });
    expect(run).toHaveBeenCalledTimes(10);
    time += 60_000; // first calls fall out of the window
    expect(await handler(event(), 'https://v2ex.com/', 'page')).toEqual(OK);
  });
});
