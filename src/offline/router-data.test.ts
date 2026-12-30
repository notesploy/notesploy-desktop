import { describe, expect, it } from 'vitest';
import {
  encodeActionData,
  encodeRouteData,
  findPaths,
  findTitle,
  hasNote,
  isUnusableData,
  renameRoute,
  replaceNote,
  type Json,
} from './router-data';

// The page bodies below were written by React Router 8.5.1's own encoder, from data shaped like
// the web app's loaders return.

const NOTE_ROUTE = 'routes/library.thread';
const THREAD = 'a1b2c3d4-0000-4000-8000-000000000001';
const FIRST = 'a1b2c3d4-0000-4000-8000-000000000011';
const SECOND = 'a1b2c3d4-0000-4000-8000-000000000012';
const THIRD = 'a1b2c3d4-0000-4000-8000-000000000013';

// The title, the takeaway and the first two notes are all "Buy oat milk", which is stored once.
// The third note is the word "text", so it shares an entry with a tag and with a field name.
const NOTE_PAGE =
  '[{"_1":2},"routes/library.thread",{"_3":4},"data",{"_5":6,"_7":8},"thread",{"_9":10,"_11":12,"_13":-5,"_14":15,"_16":17,"_18":19,"_20":19,"_21":-5,"_22":23,"_24":25,"_26":-5,"_27":28,"_29":30,"_31":32,"_33":34,"_35":36,"_37":-5,"_38":39,"_40":41,"_42":43,"_44":-5},"fallbackKey","f0f0f0f0-0000-4000-8000-000000000009","id","a1b2c3d4-0000-4000-8000-000000000001","sourceUrl","https://example.com/tea","canonicalUrl","platform","web","title","Buy oat milk","savedAt","2026-12-01T10:00:00.000Z","updatedAt","summary","pinned",false,"status","ready","stage","limitations",[],"tags",[60,53],"categories",[],"revision",3,"contentType","article","preview","spaces",[],"takeaways",[17],"notes",[45,46,47],"rewrite",{"_9":58,"_49":59,"_51":-5,"_52":-5,"_53":17,"_54":55,"_33":34},{"_9":57,"_49":56,"_51":-5,"_52":-5,"_53":17,"_54":55,"_33":56},{"_9":48,"_49":50,"_51":-5,"_52":-5,"_53":53,"_54":55,"_33":56},"a1b2c3d4-0000-4000-8000-000000000013","position",2,"startMs","endMs","text","format","markdown",1,"a1b2c3d4-0000-4000-8000-000000000012","a1b2c3d4-0000-4000-8000-000000000011",0,"tea"]\n';

const STREAMED_NOTE_PAGE =
  '[{"_1":2},"routes/library.thread",{"_3":4},"data",{"_5":6,"_7":8},"thread",{"_9":10,"_11":12},"related",["P",8],"id","a1b2c3d4-0000-4000-8000-000000000001","notes",[13],{"_9":14,"_15":16,"_17":18},"a1b2c3d4-0000-4000-8000-000000000011","text","Tea","revision",1]\nP8:[{"_20":16},"title"]\n';

// A collection sends its notes later, on lines of their own.
const SPACE =
  '[{"_1":2},"routes/space",{"_3":4},"data",{"_5":6,"_7":-5,"_8":9,"_10":11,"_12":-5,"_13":14,"_15":-5},"space",{"_16":17,"_18":19,"_20":21},"parent","subspaces",["P",9],"results",["P",11],"hybridPath","keyword",false,"firstPage","id","a1b2c3d4-0000-4000-8000-000000000001","name","Recipes","kind","manual"]';
const SPACE_PAGE =
  SPACE +
  '\nP9:[[]]\nP11:[{"_20":24,"_24":25},"page",{"_26":27,"_28":-5},"items",[29],"nextCursor",{"_16":30,"_31":19,"_32":33},"a1b2c3d4-0000-4000-8000-000000000011","title","revision",1]\n';

const NOT_PAGES = ['', '\n', 'null', '{}', '[]', '<!DOCTYPE html>', '[{"_1":'];

interface NotePage {
  [route: string]: {
    data: {
      thread: {
        title: string;
        tags: string[];
        takeaways: string[];
        notes: { id: string; text: string; revision: number }[];
      };
    };
  };
}

/** Reads a body the way React Router does, with parts that arrive later already in place. */
function decode<T>(body: string): T {
  const [first, ...later] = body.trimEnd().split('\n');
  const values: unknown[] = JSON.parse(first);
  const parts = new Map<number, number>();
  for (const line of later) {
    const colon = line.indexOf(':');
    const part: unknown = JSON.parse(line.slice(colon + 1));
    const start = typeof part === 'number' ? part : values.length;
    parts.set(Number(line.slice(1, colon)), start);
    if (Array.isArray(part)) values.push(...part);
  }
  const read = (index: number): unknown => {
    if (index === -5) return null;
    if (index === -7) return undefined;
    if (!(index in values)) throw new Error(`There is no entry ${index}.`);
    const value = values[index];
    if (Array.isArray(value)) {
      return value[0] === 'P'
        ? read(parts.get(value[1]) ?? NaN)
        : value.map(read);
    }
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        read(Number(key.slice(1))),
        read(child),
      ]),
    );
  };
  return read(0) as T;
}

const threadIn = (body: string | null, route = NOTE_ROUTE) =>
  decode<NotePage>(body ?? '')[route].data.thread;

const textsIn = (body: string | null, route?: string) =>
  threadIn(body, route).notes.map((note) => note.text);

describe('encodeRouteData and encodeActionData', () => {
  it('give the page exactly the values that went in', () => {
    const shared = { items: [], nextCursor: null };
    const data: Json = {
      library: shared,
      again: shared,
      rule: {},
      count: 0,
      one: 1,
      two: 2,
      off: false,
      empty: '',
      missing: undefined,
      // Equal to a field's name, to the route, and to each other.
      words: ['library', 'routes/library', 'data', 'same', 'same', '1', '-5'],
      nested: [[], [null, undefined, [true]]],
      text: 'a\nb\r\n"c"\\ \u2028 \u{1F375} [{"_1":2}]',
    };
    expect(decode(encodeRouteData('routes/library', data))).toStrictEqual({
      'routes/library': { data },
    });
    expect(decode(encodeActionData(data))).toStrictEqual({ data });
  });

  it('can say that there is nothing', () => {
    expect(decode(encodeRouteData('routes/x', null))).toStrictEqual({
      'routes/x': { data: null },
    });
    expect(decode(encodeActionData(undefined))).toStrictEqual({
      data: undefined,
    });
  });

  it('stay on one line, whatever the text holds', () => {
    // A second line would be read as a part that arrives later.
    const body = encodeActionData({ error: 'one\ntwo\nP1:[]' });
    expect(body.indexOf('\n')).toBe(body.length - 1);
  });
});

describe('hasNote', () => {
  it('finds the notes of a page, and nothing else that has an id', () => {
    for (const id of [FIRST, SECOND, THIRD]) {
      expect(hasNote(NOTE_PAGE, id)).toBe(true);
    }
    // The page itself has an id and a revision too, but no text to edit.
    expect(hasNote(NOTE_PAGE, THREAD)).toBe(false);
    expect(hasNote(NOTE_PAGE, 'Buy oat milk')).toBe(false);
    expect(hasNote(NOTE_PAGE, '')).toBe(false);
  });

  it('finds none in something that is not page data', () => {
    for (const body of NOT_PAGES) expect(hasNote(body, FIRST)).toBe(false);
  });
});

describe('replaceNote', () => {
  it('changes one note and leaves equal text elsewhere alone', () => {
    const expected = decode<NotePage>(NOTE_PAGE);
    const [note] = expected[NOTE_ROUTE].data.thread.notes;
    note.text = 'Buy tea';
    note.revision = 7;
    const edited = replaceNote(NOTE_PAGE, FIRST, {
      text: 'Buy tea',
      revision: 7,
    });
    expect(decode(edited ?? '')).toStrictEqual(expected);
    expect(threadIn(edited).title).toBe('Buy oat milk');
    expect(textsIn(edited)).toEqual(['Buy tea', 'Buy oat milk', 'text']);
  });

  it('changes a note whose text is also the name of a field', () => {
    const expected = decode<NotePage>(NOTE_PAGE);
    const note = expected[NOTE_ROUTE].data.thread.notes[2];
    note.text = 'words';
    note.revision = 7;
    const edited = replaceNote(NOTE_PAGE, THIRD, {
      text: 'words',
      revision: 7,
    });
    expect(decode(edited ?? '')).toStrictEqual(expected);
    // Still a note that can be found and edited again.
    expect(hasNote(edited ?? '', THIRD)).toBe(true);
    expect(threadIn(edited).tags).toEqual(['tea', 'text']);
  });

  it('puts in several edits, and the last one of each note counts', () => {
    let page: string | null = NOTE_PAGE;
    for (const [id, text] of [
      [FIRST, 'one'],
      [SECOND, 'two'],
      [FIRST, 'text'],
      [THIRD, 'one'],
      [SECOND, 'Buy oat milk'],
    ]) {
      page = replaceNote(page ?? '', id, { text: text, revision: 7 });
    }
    expect(textsIn(page)).toEqual(['text', 'Buy oat milk', 'one']);
    expect(threadIn(page).title).toBe('Buy oat milk');
    // The revision each edit was made on, not the one of the stored page.
    expect(threadIn(page).notes.map((note) => note.revision)).toEqual([
      7, 7, 7,
    ]);
  });

  it.each([
    ['nothing', ''],
    ['line breaks', '- one\n- two\r\n\n'],
    ['something that looks like page data', '"],"x"]\nP1:[{"_1":-5}]'],
    ['separators and emoji', '\u2028\u2029\0 \u{1F375}'],
    ['half of an emoji', 'cut off \ud83c'],
    ['a very long note', 'long '.repeat(10_000)],
  ])('keeps text that is %s as it was typed', (_name, text) => {
    const page = replaceNote(NOTE_PAGE, SECOND, { text: text, revision: 7 });
    expect(textsIn(page)).toEqual(['Buy oat milk', text, 'text']);
  });

  it('refuses when the edit could not be shown', () => {
    expect(
      replaceNote(NOTE_PAGE, THREAD, { text: 'x', revision: 7 }),
    ).toBeNull();
    expect(
      replaceNote(SPACE_PAGE, FIRST, { text: 'x', revision: 7 }),
    ).toBeNull();
    for (const body of NOT_PAGES) {
      expect(replaceNote(body, FIRST, { text: 'x', revision: 7 })).toBeNull();
    }
    // Another entry here would move everything that the later lines point to.
    expect(hasNote(STREAMED_NOTE_PAGE, FIRST)).toBe(true);
    expect(
      replaceNote(STREAMED_NOTE_PAGE, FIRST, { text: 'x', revision: 7 }),
    ).toBeNull();
  });
});

describe('renameRoute', () => {
  it('gives the same data under the other route', () => {
    const renamed = renameRoute(NOTE_PAGE, NOTE_ROUTE, 'routes/thread');
    expect(decode(renamed ?? '')).toStrictEqual({
      'routes/thread': decode<NotePage>(NOTE_PAGE)[NOTE_ROUTE],
    });
  });

  it('keeps the parts that arrive later in their place', () => {
    const renamed = renameRoute(SPACE_PAGE, 'routes/space', 'routes/other');
    const page = decode<Record<string, unknown>>(SPACE_PAGE);
    expect(page['routes/space']).toMatchObject({
      data: { subspaces: [], results: { kind: 'page' } },
    });
    expect(decode(renamed ?? '')).toStrictEqual({
      'routes/other': page['routes/space'],
    });
  });

  it('works together with an edit, in either order', () => {
    const to = 'routes/thread';
    // The new text is the old route's own name, which must stay as typed.
    const edited =
      replaceNote(NOTE_PAGE, FIRST, { text: NOTE_ROUTE, revision: 7 }) ?? '';
    const renamed = renameRoute(NOTE_PAGE, NOTE_ROUTE, to) ?? '';
    const texts = [NOTE_ROUTE, 'Buy oat milk', 'text'];
    expect(textsIn(renameRoute(edited, NOTE_ROUTE, to), to)).toEqual(texts);
    expect(
      textsIn(
        replaceNote(renamed, FIRST, { text: NOTE_ROUTE, revision: 7 }),
        to,
      ),
    ).toEqual(texts);
  });

  // The route's name and a note's text share one entry when they are equal.
  it('leaves a saved note alone that names the route', () => {
    const page =
      '[{"_1":2},"routes/library.thread",{"_3":4},"data",{"_5":6},"thread",{"_7":8,"_9":10,"_11":12,"_13":14},"id","a1b2c3d4-0000-4000-8000-000000000001","title","T","revision",1,"notes",[15],{"_7":16,"_17":1,"_11":12},"a1b2c3d4-0000-4000-8000-000000000011","text"]\n';
    expect(textsIn(page)).toEqual([NOTE_ROUTE]);
    const renamed = renameRoute(page, NOTE_ROUTE, 'routes/thread');
    expect(textsIn(renamed, 'routes/thread')).toEqual([NOTE_ROUTE]);
  });

  it('refuses when the page does not hold that route', () => {
    expect(renameRoute(SPACE_PAGE, NOTE_ROUTE, 'routes/thread')).toBeNull();
    // Only a route counts, not a text that happens to be equal.
    expect(renameRoute(NOTE_PAGE, 'Buy oat milk', 'x')).toBeNull();
    for (const body of NOT_PAGES) {
      expect(renameRoute(body, NOTE_ROUTE, 'routes/thread')).toBeNull();
    }
  });
});

describe('isUnusableData', () => {
  it('accepts whole pages, also when they arrive in parts', () => {
    expect(isUnusableData(NOTE_PAGE)).toBe(false);
    expect(isUnusableData(SPACE_PAGE)).toBe(false);
    expect(isUnusableData(STREAMED_NOTE_PAGE)).toBe(false);
    // The collections inside could not be loaded. The page says so itself.
    expect(
      isUnusableData(
        `${SPACE}\nP9:-5\nP11:[{"_20":23,"_23":24},"page",{"_25":26,"_27":-5},"items",[28],"nextCursor",{"_16":29,"_30":19,"_31":32},"a1b2c3d4-0000-4000-8000-000000000011","title","revision",1]\n`,
      ),
    ).toBe(false);
  });

  it('accepts a note that only writes about errors and redirects', () => {
    const page =
      '[{"_1":2},"routes/library.thread",{"_3":4},"data",{"_5":6},"thread",{"_7":8,"_9":10,"_11":12,"_13":14},"id","a1b2c3d4-0000-4000-8000-000000000001","title","error","revision",1,"notes",[15],{"_7":16,"_17":18,"_11":12},"a1b2c3d4-0000-4000-8000-000000000011","text","It sends [\\"SingleFetchRedirect\\",1] and kind: error"]\n';
    expect(threadIn(page).title).toBe('error');
    expect(textsIn(page)).toEqual([
      'It sends ["SingleFetchRedirect",1] and kind: error',
    ]);
    expect(isUnusableData(page)).toBe(false);
  });

  it('rejects a redirect to the sign-in page', () => {
    expect(
      isUnusableData(
        '[["SingleFetchRedirect",1],{"_2":3,"_4":5,"_6":7,"_8":7,"_9":7},"redirect","/login","status",302,"revalidate",false,"reload","replace"]\n',
      ),
    ).toBe(true);
  });

  it.each([
    [
      'a redirect',
      '\nP9:[[]]\nP11:[{"_20":24,"_25":26},"redirect","to","/login"]\n',
    ],
    ['an error', '\nP9:-5\nP11:[{"_20":23},"error"]\n'],
    [
      'an error after a part that repeats an earlier value',
      '\nP9:[["Z",19]]\nP11:[{"_20":24},"error"]\n',
    ],
  ])('rejects %s in a part that arrives later', (_name, rest) => {
    expect(isUnusableData(SPACE + rest)).toBe(true);
  });

  // React Router gives a part five seconds. After that it ends the page, still with status 200,
  // with an "E" line in place of the part.
  it('rejects a page with a part that the server gave up on', () => {
    expect(
      isUnusableData(
        `${SPACE}\nP9:[[]]\nE11:[["SanitizedError",24,25,-7],"Error","Unexpected Server Error"]\n`,
      ),
    ).toBe(true);
  });

  it('accepts a note that is just the name of the redirect mark', () => {
    const page =
      '[{"_1":2},"routes/library.thread",{"_3":4},"data",{"_5":6},"thread",{"_7":8,"_9":10,"_11":12,"_13":14},"id","a1b2c3d4-0000-4000-8000-000000000001","title","T","revision",1,"notes",[15],{"_7":16,"_17":18,"_11":12},"a1b2c3d4-0000-4000-8000-000000000011","text","SingleFetchRedirect"]\n';
    expect(textsIn(page)).toEqual(['SingleFetchRedirect']);
    expect(isUnusableData(page)).toBe(false);
  });

  it('rejects what is not page data, or was cut off', () => {
    for (const body of ['', 'null', '{}', '<!DOCTYPE html>', '[{"_1":']) {
      expect(isUnusableData(body)).toBe(true);
    }
    expect(isUnusableData(SPACE_PAGE.slice(0, -20))).toBe(true);
  });
});

describe('findTitle', () => {
  it('finds the title of the note, also when its text is the same', () => {
    const page = (title: string) =>
      encodeRouteData('routes/library.thread', {
        title: 'Not this one',
        thread: {
          id: 't',
          title,
          notes: [{ id: 'n', title: 'Nor this', text: 'Tea', revision: 1 }],
        },
      });
    expect(findTitle(page('Tea'))).toBe('Tea');
    expect(findTitle(page(' '))).toBeUndefined();
    expect(findTitle(encodeRouteData('routes/library', {}))).toBeUndefined();
    for (const body of NOT_PAGES) expect(findTitle(body)).toBeUndefined();
  });
});

describe('findPaths', () => {
  const NEXT = '/library?cursor=';

  it('finds the next page of the Library', () => {
    const page =
      '[{"_1":2},"routes/library",{"_3":4},"data",{"_5":6,"_7":8,"_9":10,"_11":12,"_13":-5,"_14":-5,"_15":16,"_17":18},"library",{"_19":20,"_21":22},"rule",{},"gridTier","m","nextPage","/library?cursor=eyJhIjoxfQ","firstPage","hybridPath","pageSearch","","hasBookmarks",false,"items",[23],"nextCursor","eyJhIjoxfQ",{"_24":25,"_26":27,"_28":29},"id","a1b2c3d4-0000-4000-8000-000000000001","title","Tea","revision",1]\n';
    expect(findPaths(page, NEXT)).toEqual(['/library?cursor=eyJhIjoxfQ']);
  });

  it('finds none on the last page, or in something else', () => {
    const last =
      '[{"_1":2},"routes/library",{"_3":4},"data",{"_5":6,"_7":8,"_9":10,"_11":-5,"_12":13,"_14":-5,"_15":16,"_17":18},"library",{"_19":20,"_21":-5},"rule",{},"gridTier","m","nextPage","firstPage","/library","hybridPath","pageSearch","cursor=eyJhIjoxfQ","hasBookmarks",false,"items",[22],"nextCursor",{"_23":24,"_25":26,"_27":28},"id","a1b2c3d4-0000-4000-8000-000000000001","title","Tea","revision",1]\n';
    expect(findPaths(last, NEXT)).toEqual([]);
    for (const body of NOT_PAGES) expect(findPaths(body, NEXT)).toEqual([]);
  });
});
