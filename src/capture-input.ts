import { singleHttpUrl } from './quick-capture';

// What quick capture accepts, checked before anything leaves the form. The limits and the rule for
// homepages mirror the web app's app/features/capture/capture-input.ts, and how a link is
// recognised its app/features/library/capture-link.ts.

export const HIGHLIGHT_MIN = 20;
export const HIGHLIGHT_MAX = 60_000;
/** The longest link the server takes. Nothing here goes into an address, so no less will do. */
export const LINK_LIMIT = 8192;

export const NOTHING_TO_SAVE = 'Add a link or some text.';
export const TOO_SHORT = `Add a link, or at least ${HIGHLIGHT_MIN} characters of text.`;
export const SITE_ROOT_MESSAGE =
  'Paste a link to a specific page, post or video.';
export const LINK_ONLY_HELPS = 'You can still use “Save link only”.';
export const LINK_WITH_PASSWORD =
  'This link has a user name or password in it. Take that out first.';

/** Endings that look like a domain ('next.js/app') but are file types, not sites. */
const FILE_ENDINGS = new Set(
  (
    'js mjs cjs ts jsx tsx json md mdx txt html htm css scss py rb go rs java kt swift cpp hpp ' +
    'cs php sh yml yaml toml xml csv sql vue svelte lock log env ini png jpg jpeg gif svg webp ' +
    'pdf doc docx zip'
  ).split(' '),
);
const BARE_LINK =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,63})\/\S+$/iu;

/** The link, when the text is a link and nothing else. 'www.' and 'youtu.be/…' count too. */
export function loneLink(text: string): string | undefined {
  const value = text.trim();
  if (value.length > LINK_LIMIT) return undefined;
  const ending = BARE_LINK.exec(value)?.[1].toLowerCase();
  const isBare =
    /^www\../iu.test(value) ||
    (ending !== undefined && !FILE_ENDINGS.has(ending));
  return singleHttpUrl(isBare ? `https://${value}` : value, LINK_LIMIT);
}

const CLOSING = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
] as const;

/** Every different link in a text, without the punctuation of the sentence around it. */
export function linksIn(text: string): string[] {
  const found = new Set<string>();
  for (const [match] of text.matchAll(/https?:\/\/[^\s<>"']+/giu)) {
    let candidate = match.replace(/[.,!?;:”’]+$/u, '');
    for (const [open, close] of CLOSING) {
      while (
        candidate.endsWith(close) &&
        candidate.split(close).length > candidate.split(open).length
      ) {
        candidate = candidate.slice(0, -1).replace(/[.,!?;:”’]+$/u, '');
      }
    }
    const link = singleHttpUrl(candidate, LINK_LIMIT);
    if (link !== undefined) found.add(link);
  }
  return [...found];
}

/** What 'Save link only' would save: the text itself, or the one link in it. */
export function onlyLink(text: string): string | undefined {
  const lone = loneLink(text);
  if (lone !== undefined) return lone;
  const links = linksIn(text);
  return links.length === 1 ? links[0] : undefined;
}

/** A homepage is not a note. Articles addressed by a query or a hash route are. */
export function isSiteRoot(url: URL): boolean {
  if (/[^/]/.test(url.pathname) || /^#!?\/.*[^/]/.test(url.hash)) return false;
  for (const [key, value] of url.searchParams) {
    if (!key.trim() || !value.trim()) continue;
    if (
      !/^(?:utm_.*|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|ref|ref_src|source|si|feature|pp|hl|lang|gl|igsh|mibextid|_r|_t)$/i.test(
        key,
      )
    ) {
      return false;
    }
  }
  return true;
}

/** 'example.com' alone, which is no link to save either. */
function isBareDomain(value: string): boolean {
  const ending = /^(?:[a-z0-9-]+\.)+([a-z]{2,63})\/?$/iu.exec(value)?.[1];
  return ending !== undefined && !FILE_ENDINGS.has(ending.toLowerCase());
}

function hasPassword(value: string): boolean {
  if (/\s/.test(value) || !/^https?:/iu.test(value)) return false;
  const url = URL.parse(value);
  return url !== null && (url.username !== '' || url.password !== '');
}

export function tooLongMessage(length: number): string {
  const count = (value: number) => value.toLocaleString('en-US');
  return `This text has ${count(length)} characters, and ${count(HIGHLIGHT_MAX)} fit in one save. Shorten it, or save it in parts.`;
}

export interface CaptureInput {
  mode: 'note' | 'bookmark';
  body: Record<string, string>;
}

export type CaptureCheck =
  | { ok: true; capture: CaptureInput }
  | { ok: false; message: string };

const refused = (message: string): CaptureCheck => ({ ok: false, message });

/** Turns what the form sent into the request the server will get, or says what is wrong. */
export function parseCapture(value: unknown): CaptureCheck {
  const { text, linkOnly } = (value ?? {}) as {
    text?: unknown;
    linkOnly?: unknown;
  };
  const content = typeof text === 'string' ? text.trim() : '';
  if (content === '') return refused(NOTHING_TO_SAVE);
  if (hasPassword(content)) return refused(LINK_WITH_PASSWORD);
  if (linkOnly === true) {
    const sourceUrl = onlyLink(content);
    if (sourceUrl === undefined) {
      return refused(
        linksIn(content).length > 1
          ? 'There is more than one link here. Use Save to keep the text.'
          : 'There is no link here. Use Save instead.',
      );
    }
    // The server keeps a homepage as a link, but makes no notes from it.
    return { ok: true, capture: { mode: 'bookmark', body: { sourceUrl } } };
  }
  const link = loneLink(content);
  if (link !== undefined) {
    if (isSiteRoot(new URL(link))) {
      return refused(`${SITE_ROOT_MESSAGE} ${LINK_ONLY_HELPS}`);
    }
    return { ok: true, capture: { mode: 'note', body: { sourceUrl: link } } };
  }
  if (isBareDomain(content)) return refused(SITE_ROOT_MESSAGE);
  if (content.length < HIGHLIGHT_MIN) return refused(TOO_SHORT);
  if (content.length > HIGHLIGHT_MAX) {
    return refused(tooLongMessage(content.length));
  }
  return {
    ok: true,
    capture: {
      mode: 'note',
      body: { kind: 'highlight', pastedText: content },
    },
  };
}
