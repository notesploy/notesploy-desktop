import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { ClientRequest, ClientRequestConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { requestPage } from './page-request';

const PAGE = 'https://app.notesploy.com/library';

/** Stands in for Electron's net.request. */
function network() {
  const outgoing = Object.assign(new EventEmitter(), {
    setHeader: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
    abort: vi.fn(() => outgoing.emit('abort')),
  });
  const start = vi.fn(
    (_options: ClientRequestConstructorOptions) =>
      outgoing as unknown as ClientRequest,
  );
  return {
    outgoing,
    start,
    answer(
      statusCode: number,
      headers: Record<string, string | string[]>,
      body = '',
    ) {
      const incoming = Object.assign(Readable.from([Buffer.from(body)]), {
        statusCode,
        headers,
      });
      outgoing.emit('response', incoming);
    },
  };
}

describe('requestPage', () => {
  it('asks the network itself, with the cookies of the session', async () => {
    const { start, outgoing, answer } = network();
    const request = new Request(PAGE, { headers: { accept: 'text/html' } });
    const result = requestPage(request, start);
    await vi.waitFor(() => expect(outgoing.end).toHaveBeenCalled());
    answer(200, { 'content-type': 'text/html', vary: ['a', 'b'] }, 'Hello');
    const response = await result;
    expect(start).toHaveBeenCalledWith({
      method: 'GET',
      url: PAGE,
      redirect: 'manual',
      useSessionCookies: true,
      // Without it, the request would come straight back to the shell.
      bypassCustomProtocolHandlers: true,
    });
    expect(outgoing.setHeader).toHaveBeenCalledWith('accept', 'text/html');
    expect(outgoing.write).not.toHaveBeenCalled();
    expect(response.status).toBe(200);
    expect(response.headers.get('vary')).toBe('a, b');
    expect(await response.text()).toBe('Hello');
  });

  it('sends the body of a form', async () => {
    const { start, outgoing, answer } = network();
    const request = new Request(PAGE, { method: 'POST', body: 'a=1' });
    const result = requestPage(request, start);
    await vi.waitFor(() => expect(outgoing.end).toHaveBeenCalled());
    expect(outgoing.write).toHaveBeenCalledWith(Buffer.from('a=1'));
    answer(200, {});
    expect((await result).status).toBe(200);
  });

  it('hands a redirect back, also to another site', async () => {
    const { start, outgoing } = network();
    const result = requestPage(new Request(PAGE), start);
    await vi.waitFor(() => expect(outgoing.end).toHaveBeenCalled());
    outgoing.emit('redirect', 303, 'GET', 'https://pay.example/checkout', {});
    // Electron ends a redirect that nobody follows with an error.
    outgoing.emit('error', new Error('Redirect was cancelled'));
    const response = await result;
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      'https://pay.example/checkout',
    );
  });

  it('takes an answer that may not have a body', async () => {
    const { start, outgoing, answer } = network();
    const result = requestPage(new Request(PAGE), start);
    await vi.waitFor(() => expect(outgoing.end).toHaveBeenCalled());
    answer(204, {});
    const response = await result;
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it('fails when the network does', async () => {
    const { start, outgoing } = network();
    const result = requestPage(new Request(PAGE), start);
    const failed = expect(result).rejects.toThrow('net::ERR_FAILED');
    await vi.waitFor(() => expect(outgoing.end).toHaveBeenCalled());
    outgoing.emit('error', new Error('net::ERR_FAILED'));
    await failed;
  });

  it('stops when the page does not want the answer any more', async () => {
    const { start, outgoing } = network();
    const stop = new AbortController();
    const result = requestPage(
      new Request(PAGE, { signal: stop.signal }),
      start,
    );
    const failed = expect(result).rejects.toThrow();
    await vi.waitFor(() => expect(outgoing.end).toHaveBeenCalled());
    stop.abort();
    await failed;
    expect(outgoing.abort).toHaveBeenCalledTimes(1);

    const late = network();
    await expect(
      requestPage(new Request(PAGE, { signal: stop.signal }), late.start),
    ).rejects.toThrow();
    expect(late.start).not.toHaveBeenCalled();
  });
});
