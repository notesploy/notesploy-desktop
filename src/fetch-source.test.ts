import { describe, expect, it, vi } from 'vitest';
import {
  fetchPublicSource,
  filenameFromUrl,
  isPrivateAddress,
  parseAllowedSourceUrl,
  SOURCE_USER_AGENT,
  type SourceFetchDeps,
  type SourceFetchRequestInit,
} from './fetch-source';

const PUBLIC_IP = '93.184.216.34';

function lookupMap(map: Record<string, string[]>) {
  return async (hostname: string) => {
    const addresses = map[hostname];
    if (!addresses) throw new Error(`ENOTFOUND ${hostname}`);
    return addresses.map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    }));
  };
}

function htmlResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    ...init,
  });
}

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

function makeDeps(
  fetch: (url: string, init: SourceFetchRequestInit) => Promise<Response>,
  overrides: Partial<SourceFetchDeps> = {},
): SourceFetchDeps {
  return {
    fetch,
    lookup: lookupMap({
      'v2ex.com': [PUBLIC_IP],
      'www.v2ex.com': [PUBLIC_IP],
      'api.bilibili.com': [PUBLIC_IP],
      'w3.org': [PUBLIC_IP],
      'www.w3.org': [PUBLIC_IP],
      'example.com': [PUBLIC_IP],
      'www.facebook.com': [PUBLIC_IP],
      'web.facebook.com': [PUBLIC_IP],
      'localhost.v2ex.com': ['127.0.0.1'],
      'mixed.v2ex.com': [PUBLIC_IP, '10.0.0.5'],
      'internal.v2ex.com': ['10.0.0.5'],
    }),
    ...overrides,
  };
}

describe('parseAllowedSourceUrl', () => {
  it.each([
    'https://v2ex.com/t/1037849',
    'https://www.v2ex.com/api/topics/show.json',
    'https://m.bilibili.com/video/BV1f4411M7QC',
    'https://api.bilibili.com/x/web-interface/view',
    'https://xiaoyuzhoufm.com/episode/67fe956d1f1db84a567d1b30',
    'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
    'https://V2EX.com/t/1',
    'https://v2ex.com:443/t/1',
    'https://v2ex.com./t/1',
    'https://example.com/',
    'https://www.facebook.com/barackobama/posts/1',
    'https://www.nytimes.com/2026/12/13/story.html',
  ])('accepts %s', (url) => {
    expect(parseAllowedSourceUrl(url)).not.toBeNull();
  });

  it.each([
    'http://v2ex.com/t/1',
    'https://user:pass@v2ex.com/',
    'file:///C:/secret.txt',
    'javascript:alert(1)',
    'not a url',
    'https://v2ex.com:8443/t/1',
    'https://v2ex.com:80/t/1',
    'https://v2ex.com../t/1',
    'https://intranet/',
    'https://localhost/',
    'https://foo.localhost/',
    'https://printer.local/',
    'https://api.internal/',
    'https://nas.lan/',
    'https://box.home/',
    'https://wiki.intranet/',
    'https://host.localdomain/',
    'https://app.test/',
    'https://nope.invalid/',
    'https://service.onion/',
    'https://1.0.0.127.in-addr.arpa/',
    'https://127.0.0.1/',
    'https://93.184.216.34/',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://0x7f.0.0.1/',
    'https://[::1]/',
    'https://[2606:4700:4700::1111]/',
    `https://example.com/${'a'.repeat(2048)}`,
  ])('rejects %s', (url) => {
    expect(parseAllowedSourceUrl(url)).toBeNull();
  });
});

describe('isPrivateAddress', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '127.0.0.1',
    '169.254.10.20',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '100.64.0.1',
    '100.127.255.255',
    '198.18.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '192.0.2.1',
    '198.51.100.7',
    '203.0.113.9',
  ])('treats IPv4 %s as private', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '100.128.0.1'])(
    'treats IPv4 %s as public',
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );

  it.each([
    '::',
    '::1',
    'fe80::1',
    'febf::1',
    'fc00::1',
    'fd12:3456:789a::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:192.168.0.1',
    '::127.0.0.1',
    '64:ff9b::7f00:1',
    '2002:7f00:0001::',
    '2001:db8::1',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
  ])('treats IPv6 %s as private', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8'])(
    'treats IPv6 %s as public',
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );

  it('fails closed for anything that is not an IP literal', () => {
    expect(isPrivateAddress('not-an-ip')).toBe(true);
    expect(isPrivateAddress('')).toBe(true);
  });
});

describe('filenameFromUrl', () => {
  it('decodes the last path segment', () => {
    expect(
      filenameFromUrl('https://www.w3.org/files/My%20Document%20v2.pdf'),
    ).toBe('My Document v2.pdf');
  });

  it('falls back to document.pdf when the path has no segment', () => {
    expect(filenameFromUrl('https://w3.org/')).toBe('document.pdf');
  });

  it('never returns a name with a path separator from %2F or %5C', () => {
    const slash = filenameFromUrl('https://w3.org/a/b%2Fc.pdf');
    const backslash = filenameFromUrl('https://w3.org/a/d%5Ce.pdf');
    expect(slash).toBe('b_c.pdf');
    expect(backslash).toBe('d_e.pdf');
    expect(slash).not.toMatch(/[/\\]/);
    expect(backslash).not.toMatch(/[/\\]/);
  });

  it('keeps malformed percent-encoding as-is', () => {
    expect(filenameFromUrl('https://w3.org/a/%E0%A4%A.pdf')).toBe(
      '%E0%A4%A.pdf',
    );
  });
});

describe('fetchPublicSource', () => {
  it('returns page HTML and the final URL', async () => {
    const fetch = vi.fn<
      (url: string, init: SourceFetchRequestInit) => Promise<Response>
    >(async () => htmlResponse('<html>hi</html>'));
    const result = await fetchPublicSource(
      'https://v2ex.com/t/1',
      'page',
      makeDeps(fetch),
    );
    expect(result).toEqual({
      ok: true,
      kind: 'page',
      finalUrl: 'https://v2ex.com/t/1',
      html: '<html>hi</html>',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      redirect: 'manual',
      credentials: 'omit',
    });
  });

  it('sends the Notesploy user agent and a kind-specific Accept header', async () => {
    const fetch = vi.fn<
      (url: string, init: SourceFetchRequestInit) => Promise<Response>
    >(async () => htmlResponse('x'));
    await fetchPublicSource('https://v2ex.com/', 'page', makeDeps(fetch));
    expect(SOURCE_USER_AGENT).toBe('Notesploy/1.0 (public article capture)');
    expect(fetch.mock.calls[0][1].headers).toEqual({
      'User-Agent': SOURCE_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
    });

    const pdfFetch = vi.fn<
      (url: string, init: SourceFetchRequestInit) => Promise<Response>
    >(
      async () =>
        new Response('%PDF-1.4', {
          headers: { 'content-type': 'application/pdf' },
        }),
    );
    await fetchPublicSource('https://w3.org/a.pdf', 'pdf', makeDeps(pdfFetch));
    expect(pdfFetch.mock.calls[0][1].headers.Accept).toBe('application/pdf');
  });

  it('normalises a trailing-dot host in finalUrl and the lookup', async () => {
    const fetch = vi.fn(async () => htmlResponse('x'));
    const lookup = vi.fn(lookupMap({ 'v2ex.com': [PUBLIC_IP] }));
    const result = await fetchPublicSource(
      'https://v2ex.com./t/1',
      'page',
      makeDeps(fetch, { lookup }),
    );
    expect(result).toMatchObject({
      ok: true,
      finalUrl: 'https://v2ex.com/t/1',
    });
    expect(lookup).toHaveBeenCalledWith('v2ex.com');
  });

  it('rejects a non-standard port without fetching', async () => {
    const fetch = vi.fn(async () => htmlResponse('x'));
    expect(
      await fetchPublicSource(
        'https://v2ex.com:8443/',
        'page',
        makeDeps(fetch),
      ),
    ).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a redirect that downgrades to http', async () => {
    const fetch = vi
      .fn<(url: string, init: SourceFetchRequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(redirect('http://v2ex.com/t/1'));
    expect(
      await fetchPublicSource('https://v2ex.com/t/1', 'page', makeDeps(fetch)),
    ).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects a redirect to a disallowed host', async () => {
    const fetch = vi
      .fn<(url: string, init: SourceFetchRequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(redirect('https://router.local/'));
    expect(
      await fetchPublicSource('https://v2ex.com/t/1', 'page', makeDeps(fetch)),
    ).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['application/pdf', 'application/json', 'image/png', null])(
    'returns UNSUPPORTED_CONTENT for a page response of type %s',
    async (type) => {
      const response = new Response('data', {
        status: 200,
        headers: type ? { 'content-type': type } : {},
      });
      response.headers.delete('content-type');
      if (type) response.headers.set('content-type', type);
      const fetch = vi.fn(async () => response);
      expect(
        await fetchPublicSource('https://v2ex.com/', 'page', makeDeps(fetch)),
      ).toEqual({ ok: false, error: 'UNSUPPORTED_CONTENT' });
    },
  );

  it('accepts application/xhtml+xml pages', async () => {
    const fetch = vi.fn(
      async () =>
        new Response('<html/>', {
          headers: { 'content-type': 'application/xhtml+xml; charset=utf-8' },
        }),
    );
    const result = await fetchPublicSource(
      'https://v2ex.com/',
      'page',
      makeDeps(fetch),
    );
    expect(result.ok).toBe(true);
  });

  describe('charset', () => {
    // "你好" in GBK
    const gbk = Uint8Array.from([0xc4, 0xe3, 0xba, 0xc3]);
    const bytesOf = (text: string, ...tail: Uint8Array[]) =>
      Uint8Array.from([
        ...new TextEncoder().encode(text),
        ...tail.flatMap((t) => [...t]),
      ]);
    const run = (body: BodyInit, contentType: string) =>
      fetchPublicSource(
        'https://v2ex.com/',
        'page',
        makeDeps(
          vi.fn(
            async () =>
              new Response(body, { headers: { 'content-type': contentType } }),
          ),
        ),
      );

    it('decodes GBK declared in the Content-Type header', async () => {
      const result = await run(
        bytesOf('<p>', gbk, new TextEncoder().encode('</p>')),
        'text/html; charset=gbk',
      );
      expect(result).toMatchObject({ ok: true, html: '<p>你好</p>' });
    });

    it('decodes GBK declared by <meta charset> when the header has none', async () => {
      const result = await run(
        bytesOf(
          '<meta charset="gbk"><p>',
          gbk,
          new TextEncoder().encode('</p>'),
        ),
        'text/html',
      );
      expect(result).toMatchObject({
        ok: true,
        html: '<meta charset="gbk"><p>你好</p>',
      });
    });

    it('decodes via <meta http-equiv="Content-Type"> (big5 / gb18030 labels)', async () => {
      const result = await run(
        bytesOf(
          '<meta http-equiv="Content-Type" content="text/html; charset=gb18030"><p>',
          gbk,
        ),
        'text/html',
      );
      expect(result).toMatchObject({ ok: true });
      expect((result as { html: string }).html.endsWith('<p>你好')).toBe(true);
    });

    it('falls back to utf-8 for an unknown label', async () => {
      const result = await run(
        new TextEncoder().encode('<p>héllo</p>'),
        'text/html; charset=x-bogus',
      );
      expect(result).toMatchObject({ ok: true, html: '<p>héllo</p>' });
    });

    it('defaults to utf-8 when nothing declares a charset', async () => {
      const result = await run(
        new TextEncoder().encode('<p>你好</p>'),
        'text/html',
      );
      expect(result).toMatchObject({ ok: true, html: '<p>你好</p>' });
    });

    it('decodes a multi-byte character split across stream chunks', async () => {
      const all = new TextEncoder().encode('<p>你好</p>');
      // Split in the middle of the first 3-byte character.
      const cut = 3 + 1;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(all.slice(0, cut));
          controller.enqueue(all.slice(cut));
          controller.close();
        },
      });
      const result = await run(stream, 'text/html; charset=utf-8');
      expect(result).toMatchObject({ ok: true, html: '<p>你好</p>' });
    });

    it('also handles a split character while sniffing (no header charset)', async () => {
      const all = new TextEncoder().encode(
        `<meta charset="utf-8">${'a'.repeat(2100)}你好`,
      );
      const cut = all.length - 5; // inside 你
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(all.slice(0, cut));
          controller.enqueue(all.slice(cut));
          controller.close();
        },
      });
      const result = await run(stream, 'text/html');
      expect((result as { html: string }).html.endsWith('你好')).toBe(true);
    });
  });

  it('fetches any public https page', async () => {
    const fetch = vi.fn(async () => htmlResponse('<p>public</p>'));
    const result = await fetchPublicSource(
      'https://example.com/',
      'page',
      makeDeps(fetch),
    );
    expect(result).toEqual({
      ok: true,
      kind: 'page',
      finalUrl: 'https://example.com/',
      html: '<p>public</p>',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['https://router.local/', 'https://intranet/', 'https://127.0.0.1/'])(
    'rejects %s without fetching',
    async (url) => {
      const fetch = vi.fn(async () => htmlResponse('x'));
      const result = await fetchPublicSource(url, 'page', makeDeps(fetch));
      expect(result).toEqual({ ok: false, error: 'NOT_ALLOWED' });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('rejects a host that resolves to a loopback or private address', async () => {
    const fetch = vi.fn(async () => htmlResponse('x'));
    const deps = makeDeps(fetch, {
      lookup: lookupMap({ 'v2ex.com': ['127.0.0.1'] }),
    });
    expect(await fetchPublicSource('https://v2ex.com/', 'page', deps)).toEqual({
      ok: false,
      error: 'NOT_ALLOWED',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects when any resolved address is private', async () => {
    const fetch = vi.fn(async () => htmlResponse('x'));
    const result = await fetchPublicSource(
      'https://mixed.v2ex.com/',
      'page',
      makeDeps(fetch),
    );
    expect(result).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports NETWORK when DNS lookup fails', async () => {
    const fetch = vi.fn(async () => htmlResponse('x'));
    const deps = makeDeps(fetch, { lookup: lookupMap({}) });
    expect(await fetchPublicSource('https://v2ex.com/', 'page', deps)).toEqual({
      ok: false,
      error: 'NETWORK',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('follows a redirect to another public host and returns the last URL fetched', async () => {
    const fetch = vi
      .fn<(url: string, init: SourceFetchRequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(
        redirect('https://web.facebook.com/barackobama/posts/1', 302),
      )
      .mockResolvedValueOnce(htmlResponse('<p>post</p>'));
    const result = await fetchPublicSource(
      'https://www.facebook.com/barackobama/posts/1',
      'page',
      makeDeps(fetch),
    );
    expect(result).toEqual({
      ok: true,
      kind: 'page',
      finalUrl: 'https://web.facebook.com/barackobama/posts/1',
      html: '<p>post</p>',
    });
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      'https://www.facebook.com/barackobama/posts/1',
      'https://web.facebook.com/barackobama/posts/1',
    ]);
  });

  it('re-checks public-URL rules on a redirect to an IP literal or local name', async () => {
    const fetch = vi
      .fn<(url: string, init: SourceFetchRequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(redirect('https://10.0.0.1/steal'));
    const result = await fetchPublicSource(
      'https://example.com/start',
      'page',
      makeDeps(fetch),
    );
    expect(result).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('re-runs the DNS check on a redirect hop', async () => {
    const fetch = vi
      .fn<(url: string, init: SourceFetchRequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(redirect('https://internal.v2ex.com/admin'));
    const result = await fetchPublicSource(
      'https://v2ex.com/t/1',
      'page',
      makeDeps(fetch),
    );
    expect(result).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('stops after five redirects', async () => {
    const fetch = vi.fn(async () => redirect('https://www.v2ex.com/loop', 302));
    const result = await fetchPublicSource(
      'https://v2ex.com/loop',
      'page',
      makeDeps(fetch),
    );
    expect(result).toEqual({ ok: false, error: 'HTTP_ERROR', status: 302 });
    expect(fetch).toHaveBeenCalledTimes(6);
  });

  it.each([401, 403, 412, 451])('maps %i to BLOCKED', async (status) => {
    const fetch = vi.fn(async () => new Response('no', { status }));
    expect(
      await fetchPublicSource('https://v2ex.com/', 'page', makeDeps(fetch)),
    ).toEqual({ ok: false, error: 'BLOCKED', status });
  });

  it.each([404, 500])('maps %i to HTTP_ERROR', async (status) => {
    const fetch = vi.fn(async () => new Response('no', { status }));
    expect(
      await fetchPublicSource('https://v2ex.com/', 'page', makeDeps(fetch)),
    ).toEqual({ ok: false, error: 'HTTP_ERROR', status });
  });

  it('truncates the page at the character cap and cancels the stream', async () => {
    const chunk = new TextEncoder().encode('a'.repeat(1000));
    let cancelled = false;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 10) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetch = vi.fn(
      async () =>
        new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    );
    const result = await fetchPublicSource(
      'https://example.com/',
      'page',
      makeDeps(fetch, { maxHtmlCharacters: 5000 }),
    );
    expect(result).toEqual({
      ok: true,
      kind: 'page',
      finalUrl: 'https://example.com/',
      html: 'a'.repeat(5000),
    });
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(10);
  });

  it('returns TIMEOUT when the request never settles', async () => {
    const fetch = vi.fn(() => new Promise<Response>(() => undefined));
    const result = await fetchPublicSource(
      'https://v2ex.com/',
      'page',
      makeDeps(fetch, { timeoutMs: 20 }),
    );
    expect(result).toEqual({ ok: false, error: 'TIMEOUT' });
  });

  it('returns NETWORK when fetch rejects', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('net::ERR_CONNECTION_RESET');
    });
    expect(
      await fetchPublicSource('https://v2ex.com/', 'page', makeDeps(fetch)),
    ).toEqual({ ok: false, error: 'NETWORK' });
  });

  it('returns PDF bytes with a filename from the final URL', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4\n%%EOF');
    const fetch = vi.fn(
      async () =>
        new Response(pdf, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
    );
    const result = await fetchPublicSource(
      'https://www.w3.org/files/dummy%20file.pdf',
      'pdf',
      makeDeps(fetch),
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.kind === 'pdf') {
      expect(result.filename).toBe('dummy file.pdf');
      expect(result.finalUrl).toBe('https://www.w3.org/files/dummy%20file.pdf');
      expect(new Uint8Array(result.bytes)).toEqual(pdf);
    } else {
      throw new Error('expected a pdf result');
    }
  });

  it('accepts a PDF whose content-type is pdf even without the magic bytes', async () => {
    const fetch = vi.fn(
      async () =>
        new Response('not really', {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        }),
    );
    const result = await fetchPublicSource(
      'https://w3.org/a.pdf',
      'pdf',
      makeDeps(fetch),
    );
    expect(result.ok).toBe(true);
  });

  it('rejects a PDF response that is neither pdf-typed nor starts with %PDF', async () => {
    const fetch = vi.fn(async () => htmlResponse('<html>login</html>'));
    expect(
      await fetchPublicSource('https://w3.org/a.pdf', 'pdf', makeDeps(fetch)),
    ).toEqual({ ok: false, error: 'HTTP_ERROR', status: 200 });
  });

  it('cancels a non-pdf-typed stream on the first chunk when it does not start with %PDF', async () => {
    const chunk = new TextEncoder().encode('<html>not a pdf</html>');
    let cancelled = false;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 10) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetch = vi.fn(
      async () =>
        new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
    );
    expect(
      await fetchPublicSource('https://w3.org/a.pdf', 'pdf', makeDeps(fetch)),
    ).toEqual({ ok: false, error: 'HTTP_ERROR', status: 200 });
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(10);
  });

  it('accepts a non-pdf-typed response whose %PDF magic bytes are split across chunks', async () => {
    const part1 = new TextEncoder().encode('%P');
    const part2 = new TextEncoder().encode('DF-1.4\n%%EOF');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(part1);
        controller.enqueue(part2);
        controller.close();
      },
    });
    const fetch = vi.fn(
      async () =>
        new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
    );
    const result = await fetchPublicSource(
      'https://w3.org/a.pdf',
      'pdf',
      makeDeps(fetch),
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.kind === 'pdf') {
      expect(new TextDecoder().decode(result.bytes)).toBe('%PDF-1.4\n%%EOF');
    }
  });

  it('rejects a truncated non-pdf-typed response shorter than 4 bytes', async () => {
    const fetch = vi.fn(
      async () =>
        new Response('%PD', {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
    );
    expect(
      await fetchPublicSource('https://w3.org/a.pdf', 'pdf', makeDeps(fetch)),
    ).toEqual({ ok: false, error: 'HTTP_ERROR', status: 200 });
  });

  it('returns TOO_LARGE when a PDF exceeds the byte cap', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(new Uint8Array(2000), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        }),
    );
    expect(
      await fetchPublicSource(
        'https://w3.org/a.pdf',
        'pdf',
        makeDeps(fetch, { maxPdfBytes: 1000 }),
      ),
    ).toEqual({ ok: false, error: 'TOO_LARGE' });
  });
});
