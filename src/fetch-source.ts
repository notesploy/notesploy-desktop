import { isIP } from 'node:net';

// Pure, Electron-free logic for the `notesploy:fetch-source` IPC call. The Electron
// session and DNS lookup are injected through SourceFetchDeps, so this module is unit-tested
// without starting Electron (see fetch-source.test.ts).

// Client fetch v2: any public https DNS name may be fetched (no host allowlist), while IP
// literals, single-label names, private/reserved suffixes, non-default ports, credentials,
// and DNS answers pointing at private addresses are rejected on the initial URL and every
// redirect hop. Mirrors notesploy-api/src/retrieval/client-fetch.ts and notesploy-extension.
export const SOURCE_MAX_URL_LENGTH = 2048;
const PRIVATE_NAME =
  /(?:^|\.)(?:localhost|local|internal|lan|home|intranet|localdomain|test|invalid|onion|arpa)$/;

export const SOURCE_FETCH_TIMEOUT_MS = 15_000;
export const SOURCE_MAX_REDIRECTS = 5;
export const SOURCE_MAX_HTML_CHARACTERS = 2_000_000;
export const SOURCE_MAX_PDF_BYTES = 50 * 1024 * 1024;
// Same UA as the server. Measured from a home IP, a Chrome-style UA without cookies gets
// 403/412 from these sites, while this honest UA gets 200.
export const SOURCE_USER_AGENT = 'Notesploy/1.0 (public article capture)';
export const SOURCE_ACCEPT_PAGE = 'text/html,application/xhtml+xml';
export const SOURCE_ACCEPT_PDF = 'application/pdf';
const CHARSET_SNIFF_BYTES = 2048;

const BLOCKED_STATUSES = new Set([401, 403, 412, 451]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type SourceKind = 'page' | 'pdf';

export type SourceFetchError =
  | 'NOT_ALLOWED'
  | 'BLOCKED'
  | 'HTTP_ERROR'
  | 'TOO_LARGE'
  | 'UNSUPPORTED_CONTENT'
  | 'BUSY'
  | 'TIMEOUT'
  | 'NETWORK';

export type SourceFetchResult =
  | { ok: true; kind: 'page'; finalUrl: string; html: string }
  | {
      ok: true;
      kind: 'pdf';
      finalUrl: string;
      bytes: ArrayBuffer;
      filename: string;
    }
  | { ok: false; error: SourceFetchError; status?: number };

export interface LookupAddress {
  address: string;
  family: number;
}

export interface SourceFetchRequestInit {
  redirect: 'manual';
  credentials: 'omit';
  headers: Record<string, string>;
  signal: AbortSignal;
}

export interface SourceFetchDeps {
  fetch(url: string, init: SourceFetchRequestInit): Promise<Response>;
  lookup(hostname: string): Promise<LookupAddress[]>;
  timeoutMs?: number;
  maxHtmlCharacters?: number;
  maxPdfBytes?: number;
}

/** True for a public DNS hostname: not an IP literal, not single-label, not a private-use or reserved name. */
export function isPublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host || host.endsWith('.') || !host.includes('.')) return false;
  if (host.startsWith('[') || host.includes(':')) return false; // IPv6 literal
  if (isIP(host) !== 0) return false;
  if (/^[\d.]+$/.test(host) || /^0x[\da-f]+$/i.test(host)) return false; // IPv4 literal in any spelling
  return !PRIVATE_NAME.test(host);
}

/**
 * Returns the parsed URL when it is https, within the length limit, has no credentials,
 * uses the default port, and names a public DNS host.
 */
export function parseAllowedSourceUrl(input: string): URL | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '') return null;
  if (url.port !== '' && url.port !== '443') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!isPublicHostname(host)) return null;
  // Normalise a trailing-dot host so lookups, requests and finalUrl use the bare name.
  url.hostname = host;
  if (url.href.length > SOURCE_MAX_URL_LENGTH) return null;
  return url;
}

/** True for any address that must never be fetched: private, loopback, link-local, unique-local, CGNAT, unspecified, multicast, or not an IP at all (fail closed). */
export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPrivateIPv4(address);
  if (version === 6) return isPrivateIPv6(address);
  return true;
}

function parseIPv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => Number(part));
  return numbers.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? numbers
    : null;
}

function isPrivateIPv4(address: string): boolean {
  const octets = parseIPv4(address);
  if (!octets) return true;
  const [a, b, c] = octets;
  return (
    a === 0 || // 0.0.0.0/8 unspecified and "this network"
    a === 10 || // 10.0.0.0/8 private
    a === 127 || // 127.0.0.0/8 loopback
    (a === 100 && b >= 64 && b <= 127) || // 100.64.0.0/10 CGNAT
    (a === 169 && b === 254) || // 169.254.0.0/16 link-local
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 private
    (a === 192 && b === 0 && c === 0) || // 192.0.0.0/24 IETF protocol assignments
    (a === 192 && b === 0 && c === 2) || // 192.0.2.0/24 documentation
    (a === 192 && b === 168) || // 192.168.0.0/16 private
    (a === 198 && (b === 18 || b === 19)) || // 198.18.0.0/15 benchmarking
    (a === 198 && b === 51 && c === 100) || // 198.51.100.0/24 documentation
    (a === 203 && b === 0 && c === 113) || // 203.0.113.0/24 documentation
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expands an IPv6 literal (with optional zone id and embedded IPv4 tail) into eight 16-bit groups. */
function parseIPv6(address: string): number[] | null {
  let text = address.split('%')[0];
  if (text.includes('.')) {
    const lastColon = text.lastIndexOf(':');
    const v4 = parseIPv4(text.slice(lastColon + 1));
    if (!v4) return null;
    const hi = (v4[0] << 8) | v4[1];
    const lo = (v4[2] << 8) | v4[3];
    text = `${text.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] =>
    part === ''
      ? []
      : part
          .split(':')
          .map((group) =>
            /^[0-9a-fA-F]{1,4}$/.test(group) ? parseInt(group, 16) : Number.NaN,
          );

  const head = parseGroups(halves[0]);
  const tail = halves.length === 2 ? parseGroups(halves[1]) : [];
  if ([...head, ...tail].some((group) => Number.isNaN(group))) return null;

  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...Array.from({ length: missing }, () => 0), ...tail];
}

function ipv4FromGroups(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isPrivateIPv6(address: string): boolean {
  const g = parseIPv6(address);
  if (!g) return true;

  // ::/96 covers unspecified (::), loopback (::1) and the deprecated IPv4-compatible form.
  if (g.slice(0, 6).every((group) => group === 0)) return true;
  // ::ffff:0:0/96 IPv4-mapped, e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1.
  if (g.slice(0, 5).every((group) => group === 0) && g[5] === 0xffff) {
    return isPrivateIPv4(ipv4FromGroups(g[6], g[7]));
  }
  // 64:ff9b::/96 NAT64 embeds an IPv4 address in the low 32 bits.
  if (
    g[0] === 0x64 &&
    g[1] === 0xff9b &&
    g.slice(2, 6).every((group) => group === 0)
  ) {
    return isPrivateIPv4(ipv4FromGroups(g[6], g[7]));
  }
  // 2002::/16 6to4 embeds an IPv4 address in bits 16-47.
  if (g[0] === 0x2002) {
    return isPrivateIPv4(ipv4FromGroups(g[1], g[2]));
  }
  // 2001::/32 Teredo and 2001:db8::/32 documentation.
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true;
  // fe80::/10 link-local.
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // fc00::/7 unique-local.
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // ff00::/8 multicast.
  if ((g[0] & 0xff00) === 0xff00) return true;
  return false;
}

export function filenameFromUrl(finalUrl: string): string {
  const segments = new URL(finalUrl).pathname.split('/').filter(Boolean);
  const last = segments[segments.length - 1] ?? '';
  let decoded: string;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    decoded = last;
  }
  // Decoding can reintroduce separators (%2F, %5C), so both are replaced with '_'.
  const safe = [...decoded]
    .map((char) =>
      char === '/' || char === '\\' || char.charCodeAt(0) < 0x20 ? '_' : char,
    )
    .join('')
    .trim();
  return safe || 'document.pdf';
}

type HopResult =
  | { ok: true; url: URL }
  | { ok: false; error: 'NOT_ALLOWED' | 'NETWORK' };

/** Public-URL rules plus DNS check for one URL. Run on the first request and on every redirect hop. */
export async function checkSourceHop(
  input: string,
  lookup: SourceFetchDeps['lookup'],
): Promise<HopResult> {
  const url = parseAllowedSourceUrl(input);
  if (!url) return { ok: false, error: 'NOT_ALLOWED' };

  // Best-effort only: Chromium resolves the name again when it connects, so a DNS
  // rebinding answer can differ from this one. The public-URL rules above and the
  // cookie-less GET limit exposure; this check rejects obviously internal answers.
  // IP pinning is deliberately not attempted.
  let addresses: LookupAddress[];
  try {
    addresses = await lookup(url.hostname);
  } catch {
    return { ok: false, error: 'NETWORK' };
  }
  if (addresses.length === 0) return { ok: false, error: 'NETWORK' };
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    return { ok: false, error: 'NOT_ALLOWED' };
  }
  return { ok: true, url };
}

class SourceTimeoutError extends Error {}

/** Rejects with a timeout error as soon as the signal aborts, even if the wrapped promise never settles. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new SourceTimeoutError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new SourceTimeoutError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}

function decoderFor(label: string | undefined): TextDecoder {
  try {
    return new TextDecoder(label ?? 'utf-8');
  } catch {
    return new TextDecoder('utf-8'); // unknown label
  }
}

function headerCharset(contentType: string | null): string | undefined {
  return /charset=["']?([^;"'\s]+)/i.exec(contentType ?? '')?.[1];
}

/** Finds `<meta charset=...>` or `<meta http-equiv="Content-Type" content="...charset=...">` in the first bytes. */
function sniffMetaCharset(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder('latin1').decode(
    bytes.subarray(0, CHARSET_SNIFF_BYTES),
  );
  return /<meta[^>]+?charset\s*=\s*["']?([^"'\s;>/]+)/i.exec(head)?.[1];
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readText(
  response: Response,
  signal: AbortSignal,
  maxCharacters: number,
): Promise<string> {
  if (maxCharacters <= 0) {
    discardBody(response);
    return '';
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const fromHeader = headerCharset(response.headers.get('content-type'));
  let decoder: TextDecoder | undefined = fromHeader
    ? decoderFor(fromHeader)
    : undefined;
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let text = '';

  const feed = (bytes: Uint8Array): boolean => {
    text += decoder!.decode(bytes, { stream: true });
    if (text.length >= maxCharacters) {
      void reader.cancel().catch(() => undefined);
      return false;
    }
    return true;
  };

  for (;;) {
    const chunk = await untilAborted(reader.read(), signal);
    if (chunk.done) break;
    if (!decoder) {
      // No charset in the header: buffer the first ~2 KB and sniff the meta tag.
      pending.push(chunk.value);
      pendingBytes += chunk.value.byteLength;
      if (pendingBytes < CHARSET_SNIFF_BYTES) continue;
      const head = concatBytes(pending);
      pending = [];
      decoder = decoderFor(sniffMetaCharset(head));
      if (!feed(head)) return text.slice(0, maxCharacters);
      continue;
    }
    if (!feed(chunk.value)) return text.slice(0, maxCharacters);
  }
  if (!decoder) {
    const head = concatBytes(pending);
    decoder = decoderFor(sniffMetaCharset(head));
    pending = [];
    text += decoder.decode(head, { stream: true });
  }
  text += decoder.decode();
  return text.length > maxCharacters ? text.slice(0, maxCharacters) : text;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46] as const; // %PDF

async function readBytes(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
  requirePdfMagic = false,
): Promise<Uint8Array | 'TOO_LARGE' | 'NOT_PDF'> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    discardBody(response);
    return 'TOO_LARGE';
  }
  if (!response.body) return requirePdfMagic ? 'NOT_PDF' : new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let magicChecked = !requirePdfMagic;
  for (;;) {
    const chunk = await untilAborted(reader.read(), signal);
    if (chunk.done) break;
    const value = chunk.value;
    if (!magicChecked) {
      for (
        let i = 0;
        i < value.byteLength && total + i < PDF_MAGIC.length;
        i += 1
      ) {
        if (value[i] !== PDF_MAGIC[total + i]) {
          void reader.cancel().catch(() => undefined);
          return 'NOT_PDF';
        }
      }
      if (total + value.byteLength >= PDF_MAGIC.length) {
        magicChecked = true;
      }
    }
    total += value.byteLength;
    if (total > maxBytes) {
      void reader.cancel().catch(() => undefined);
      return 'TOO_LARGE';
    }
    chunks.push(value);
  }
  if (!magicChecked) return 'NOT_PDF';

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Fetches a public page or PDF on behalf of the Notesploy web app. The request runs
 * without cookies, every redirect hop is re-checked (public-URL rules and DNS), and the whole
 * call is bounded by one timeout.
 */
export async function fetchPublicSource(
  url: string,
  kind: SourceKind,
  deps: SourceFetchDeps,
): Promise<SourceFetchResult> {
  const controller = new AbortController();
  const timeoutMs = deps.timeoutMs ?? SOURCE_FETCH_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchWithHops(url, kind, deps, controller.signal);
  } catch (error) {
    if (error instanceof SourceTimeoutError || controller.signal.aborted) {
      return { ok: false, error: 'TIMEOUT' };
    }
    return { ok: false, error: 'NETWORK' };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithHops(
  startUrl: string,
  kind: SourceKind,
  deps: SourceFetchDeps,
  signal: AbortSignal,
): Promise<SourceFetchResult> {
  let current = startUrl;
  let redirectsFollowed = 0;

  for (;;) {
    const hop = await untilAborted(
      checkSourceHop(current, deps.lookup),
      signal,
    );
    if (!hop.ok) return { ok: false, error: hop.error };

    const finalUrl = hop.url.href;
    const response = await untilAborted(
      deps.fetch(finalUrl, {
        redirect: 'manual',
        credentials: 'omit',
        headers: {
          'User-Agent': SOURCE_USER_AGENT,
          Accept: kind === 'page' ? SOURCE_ACCEPT_PAGE : SOURCE_ACCEPT_PDF,
        },
        signal,
      }),
      signal,
    );

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      discardBody(response);
      if (!location || redirectsFollowed >= SOURCE_MAX_REDIRECTS) {
        return { ok: false, error: 'HTTP_ERROR', status: response.status };
      }
      let next: string;
      try {
        next = new URL(location, finalUrl).href;
      } catch {
        return { ok: false, error: 'HTTP_ERROR', status: response.status };
      }
      redirectsFollowed += 1;
      current = next;
      continue;
    }

    if (BLOCKED_STATUSES.has(response.status)) {
      discardBody(response);
      return { ok: false, error: 'BLOCKED', status: response.status };
    }
    if (!response.ok) {
      discardBody(response);
      return { ok: false, error: 'HTTP_ERROR', status: response.status };
    }

    if (kind === 'page') {
      const contentType = (response.headers.get('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (
        contentType !== 'text/html' &&
        contentType !== 'application/xhtml+xml'
      ) {
        discardBody(response);
        return { ok: false, error: 'UNSUPPORTED_CONTENT' };
      }
      const html = await readText(
        response,
        signal,
        deps.maxHtmlCharacters ?? SOURCE_MAX_HTML_CHARACTERS,
      );
      return { ok: true, kind: 'page', finalUrl, html };
    }

    const isPdfType = (response.headers.get('content-type') ?? '')
      .toLowerCase()
      .includes('pdf');
    const bytes = await readBytes(
      response,
      signal,
      deps.maxPdfBytes ?? SOURCE_MAX_PDF_BYTES,
      !isPdfType,
    );
    if (bytes === 'TOO_LARGE') return { ok: false, error: 'TOO_LARGE' };
    if (bytes === 'NOT_PDF') {
      return { ok: false, error: 'HTTP_ERROR', status: response.status };
    }
    return {
      ok: true,
      kind: 'pdf',
      finalUrl,
      bytes: bytes.buffer as ArrayBuffer,
      filename: filenameFromUrl(finalUrl),
    };
  }
}
