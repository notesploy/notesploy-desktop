// The web app's pages load their data in React Router's single-fetch format: one line of JSON
// holding a flat array. Entry 0 is the root value. An object is written as
// {"_<index of the key>": <index of the value>}, an array lists the indexes of its values, and
// negative indexes stand for constants such as null. This module reads and writes just enough of
// it to answer the page while Notesploy is offline.

export type Json =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly Json[]
  | { readonly [key: string]: Json };

const UNDEFINED = -7;
const NULL = -5;

type Flat = unknown[];
type Fields = Record<string, number>;

/** Writes plain JSON data in the single-fetch format. */
export function encodeData(value: Json): string {
  const flat: Flat = [];
  const known = new Map<unknown, number>();
  const add = (item: Json): number => {
    if (item === undefined) return UNDEFINED;
    if (item === null) return NULL;
    const existing = known.get(item);
    if (existing !== undefined) return existing;
    const index = flat.length;
    known.set(item, index);
    flat.push(null);
    if (Array.isArray(item)) {
      flat[index] = item.map(add);
    } else if (typeof item === 'object') {
      const fields: Fields = {};
      for (const [key, child] of Object.entries(item)) {
        fields[`_${add(key)}`] = add(child as Json);
      }
      flat[index] = fields;
    } else {
      flat[index] = item;
    }
    return index;
  };
  add(value);
  return `${JSON.stringify(flat)}\n`;
}

/** The body a page gets for one route's loader. */
export function encodeRouteData(routeId: string, data: Json): string {
  return encodeData({ [routeId]: { data } });
}

/** The body a form gets for its action. */
export function encodeActionData(data: Json): string {
  return encodeData({ data });
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Streamed pages add more lines, whose indexes continue the first line's. Only the first line is
// read here, so nothing may be appended to it when there are others.
function parse(body: string): { flat: Flat; rest: string[] } | null {
  const [first, ...rest] = body.split('\n').filter((line) => line !== '');
  if (first === undefined) return null;
  try {
    const flat: unknown = JSON.parse(first);
    return Array.isArray(flat) ? { flat, rest } : null;
  } catch {
    return null;
  }
}

/** Finds the value index of a named field, and the key as it is written in the entry. */
function field(flat: Flat, entry: Fields, name: string) {
  for (const [key, index] of Object.entries(entry)) {
    if (key.startsWith('_') && flat[Number(key.slice(1))] === name) {
      return { key, index };
    }
  }
  return undefined;
}

function noteEntries(flat: Flat, noteId: string): Fields[] {
  return flat.filter((entry): entry is Fields => {
    if (!isFields(entry)) return false;
    const id = field(flat, entry, 'id');
    const text = field(flat, entry, 'text');
    const revision = field(flat, entry, 'revision');
    return (
      id !== undefined &&
      flat[id.index] === noteId &&
      text !== undefined &&
      typeof flat[text.index] === 'string' &&
      revision !== undefined
    );
  });
}

/** The note as the page data has it. */
export function findNote(
  body: string,
  noteId: string,
): { text: string; revision: number } | undefined {
  const parsed = parse(body);
  if (!parsed) return undefined;
  const { flat } = parsed;
  const [entry] = noteEntries(flat, noteId);
  if (!entry) return undefined;
  const text = flat[field(flat, entry, 'text')?.index ?? -1];
  const revision = flat[field(flat, entry, 'revision')?.index ?? -1];
  return typeof text === 'string' && typeof revision === 'number'
    ? { text, revision }
    : undefined;
}

/** The title of the note whose page this is. */
export function findTitle(body: string): string | undefined {
  const { flat } = parse(body) ?? { flat: [] };
  const child = (entry: unknown, name: string): unknown =>
    isFields(entry) ? flat[field(flat, entry, name)?.index ?? -1] : undefined;
  if (!isFields(flat[0])) return undefined;
  for (const index of Object.values(flat[0])) {
    const thread = child(child(flat[index], 'data'), 'thread');
    const title = child(thread, 'title');
    if (typeof title === 'string' && title.trim() !== '') return title;
  }
  return undefined;
}

/** Whether the page data holds an editable note with this id. */
export function hasNote(body: string, noteId: string): boolean {
  const parsed = parse(body);
  return parsed !== null && noteEntries(parsed.flat, noteId).length > 0;
}

/**
 * Puts an unsent edit into a stored page, so reopening the note shows what the user wrote. The
 * page also gets the revision the edit is based on: with the server's newer one, the next save
 * would claim to know a version that nobody has seen. Returns null when the note is not in the
 * page or the page is in a form this module does not know.
 */
export function replaceNote(
  body: string,
  noteId: string,
  { text, revision }: { text: string; revision: number },
): string | null {
  const parsed = parse(body);
  if (!parsed || parsed.rest.length > 0) return null;
  const { flat } = parsed;
  const entries = noteEntries(flat, noteId);
  if (entries.length === 0) return null;
  // Equal values share one entry, so the new ones get their own instead of changing the old.
  const values = {
    text: flat.push(text) - 1,
    revision: flat.push(revision) - 1,
  };
  for (const entry of entries) {
    for (const [name, index] of Object.entries(values)) {
      const target = field(flat, entry, name);
      if (target) entry[target.key] = index;
    }
  }
  return `${JSON.stringify(flat)}\n`;
}

/** The same loader data under another route id. A note's page and its overlay differ only in that. */
export function renameRoute(
  body: string,
  from: string,
  to: string,
): string | null {
  const parsed = parse(body);
  if (!parsed || !isFields(parsed.flat[0])) return null;
  const { flat, rest } = parsed;
  const target = field(flat, parsed.flat[0], from);
  if (!target) return null;
  if (rest.length > 0) {
    // Nothing may be added before the later lines, so the name itself is changed.
    flat[Number(target.key.slice(1))] = to;
  } else {
    // A note that is just this name shares its entry, so the new name gets its own.
    const index = flat.push(to) - 1;
    const root = parsed.flat[0];
    root[`_${index}`] = target.index;
    delete root[target.key];
  }
  return `${[JSON.stringify(flat), ...rest].join('\n')}\n`;
}

// Later lines look like "P3:[…]" and continue the first line's indexes.
function parseAll(body: string): Flat | null {
  const parsed = parse(body);
  if (!parsed) return null;
  const all = [...parsed.flat];
  for (const line of parsed.rest) {
    try {
      const value: unknown = JSON.parse(line.slice(line.indexOf(':') + 1));
      if (Array.isArray(value)) all.push(...value);
    } catch {
      return null;
    }
  }
  return all;
}

/**
 * Whether an answer really sends the user somewhere else (usually to sign in), or has a part that
 * failed: {kind: "redirect" | "error"}, or a later line "E3:[…]" when the server gave up on it.
 * None of these may be kept.
 */
export function isUnusableData(body: string): boolean {
  const flat = parseAll(body);
  if (!flat || /\nE\d+:/.test(body)) return true;
  return flat.some((entry) => {
    if (Array.isArray(entry)) return entry[0] === 'SingleFetchRedirect';
    const kind = isFields(entry) ? field(flat, entry, 'kind') : undefined;
    const value = kind && flat[kind.index];
    return value === 'redirect' || value === 'error';
  });
}

/** Every "/library?cursor=…" style link in the page data, used to follow a list to its next page. */
export function findPaths(body: string, prefix: string): string[] {
  const parsed = parse(body);
  if (!parsed) return [];
  return parsed.flat.filter(
    (value): value is string =>
      typeof value === 'string' && value.startsWith(prefix),
  );
}
