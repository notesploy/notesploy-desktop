import { Readable } from 'node:stream';
import type {
  ClientRequest,
  ClientRequestConstructorOptions,
  IncomingMessage,
} from 'electron';

// Asks the network for a whole page on behalf of the browser. Unlike session.fetch, this hands a
// redirect back as it is. The browser then follows it by itself: the address changes with it, and
// a page outside Notesploy, such as the checkout, opens in the default browser.

const WITHOUT_BODY = new Set([101, 204, 205, 304]);

export async function requestPage(
  request: Request,
  start: (options: ClientRequestConstructorOptions) => ClientRequest,
): Promise<Response> {
  const body = request.body ? Buffer.from(await request.arrayBuffer()) : null;
  request.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const outgoing = start({
      method: request.method,
      url: request.url,
      redirect: 'manual',
      useSessionCookies: true,
      bypassCustomProtocolHandlers: true,
    });
    for (const [name, value] of request.headers) {
      outgoing.setHeader(name, value);
    }
    request.signal.addEventListener('abort', () => outgoing.abort(), {
      once: true,
    });
    outgoing.on('redirect', (status, _method, location) => {
      resolve(new Response(null, { status, headers: { location } }));
    });
    outgoing.on('response', (incoming: IncomingMessage) => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        headers.set(name, Array.isArray(value) ? value.join(', ') : value);
      }
      const status = incoming.statusCode;
      const content = WITHOUT_BODY.has(status)
        ? null
        : (Readable.toWeb(
            incoming as unknown as Readable,
          ) as unknown as ReadableStream);
      resolve(new Response(content, { status, headers }));
    });
    // Also comes after a redirect, which is not followed here. The answer is given by then.
    outgoing.on('error', reject);
    outgoing.on('abort', () => reject(new Error('The request was aborted.')));
    if (body) outgoing.write(body);
    outgoing.end();
  });
}
