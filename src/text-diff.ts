// Finds what differs between two versions of a text, so that the window that shows them can mark
// it. Lines are compared first, then the words inside the lines that differ. Every comparison has
// a limit: for two texts with little in common, "all of this differs" is the honest answer, and it
// has to come at once also for the longest note.

export interface Piece {
  text: string;
  /** Which difference this belongs to, counted from 0. Undefined for text both versions have. */
  change?: number;
}

export interface Comparison {
  /**
   * The pieces of each version, which together are the whole text. Every difference is in both
   * lists. Where one version has nothing for it, its piece is empty.
   */
  one: Piece[];
  other: Piece[];
  changes: number;
}

/** The same tokens on both sides: where they begin on each, and how many. */
type Run = [one: number, other: number, length: number];

/** A part of both texts. Equal, or two different things in the same place. */
interface Part {
  same: boolean;
  one: string;
  other: string;
}

// How many insertions and deletions one comparison may find before it gives up.
const MOST_EDITS = 1_500;
// How many steps all comparisons of two texts may take together: a few tens of milliseconds.
const MOST_STEPS = 3_000_000;
// With less than this in common, single words that happen to be the same only confuse.
const ALIKE_ENOUGH = 0.3;

/** Numbers for the tokens of both lists, so that comparing two of them is quick. */
function numbered(one: string[], other: string[]): [Int32Array, Int32Array] {
  const known = new Map<string, number>();
  const read = (tokens: string[]) =>
    Int32Array.from(tokens, (token) => {
      const number = known.get(token) ?? known.size;
      known.set(token, number);
      return number;
    });
  return [read(one), read(other)];
}

/** Myers' algorithm: the longest common runs, or null when the two lists differ too much. */
function commonRuns(
  one: Int32Array,
  other: Int32Array,
  steps: { left: number },
): Run[] | null {
  const most = Math.min(one.length + other.length, MOST_EDITS);
  const middle = most + 1;
  // For every diagonal, how far into `one` the best path so far has come.
  const reached = new Int32Array(2 * most + 3);
  const history: Int32Array[] = [];
  const goesDown = (from: Int32Array, at: number, k: number, edits: number) =>
    k === -edits || (k !== edits && from[at + k - 1] < from[at + k + 1]);

  for (let edits = 0; edits <= most; edits++) {
    steps.left -= edits + 1;
    if (steps.left < 0) return null;
    for (let k = -edits; k <= edits; k += 2) {
      let x = goesDown(reached, middle, k, edits)
        ? reached[middle + k + 1]
        : reached[middle + k - 1] + 1;
      while (
        x < one.length &&
        x - k < other.length &&
        one[x] === other[x - k]
      ) {
        x++;
      }
      reached[middle + k] = x;
      if (x >= one.length && x - k >= other.length) {
        return walkBack(history, one.length, other.length, edits, goesDown);
      }
    }
    history.push(reached.slice(middle - edits, middle + edits + 1));
  }
  return null;
}

function walkBack(
  history: Int32Array[],
  oneLength: number,
  otherLength: number,
  allEdits: number,
  goesDown: (from: Int32Array, at: number, k: number, edits: number) => boolean,
): Run[] {
  const runs: Run[] = [];
  let x = oneLength;
  let k = oneLength - otherLength;
  for (let edits = allEdits; edits > 0; edits--) {
    const before = history[edits - 1];
    const at = edits - 1;
    const down = goesDown(before, at, k, edits);
    const from = down ? k + 1 : k - 1;
    const start = before[at + from] + (down ? 0 : 1);
    if (x > start) runs.push([start, start - k, x - start]);
    x = before[at + from];
    k = from;
  }
  if (x > 0) runs.push([0, 0, x]);
  return runs.reverse();
}

function partsOf(one: string[], other: string[], runs: Run[]): Part[] {
  const parts: Part[] = [];
  let [i, j] = [0, 0];
  for (const [nextOne, nextOther, length] of [
    ...runs,
    [one.length, other.length, 0] as Run,
  ]) {
    if (nextOne > i || nextOther > j) {
      parts.push({
        same: false,
        one: one.slice(i, nextOne).join(''),
        other: other.slice(j, nextOther).join(''),
      });
    }
    if (length > 0) {
      const text = one.slice(nextOne, nextOne + length).join('');
      parts.push({ same: true, one: text, other: text });
    }
    [i, j] = [nextOne + length, nextOther + length];
  }
  return parts;
}

let segmenter: Intl.Segmenter | undefined;

/** Words, spaces and signs. Knows languages that write without spaces, and whole emojis. */
function wordsOf(text: string): string[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'word' });
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

const lengthOf = (parts: Part[], side: 'one' | 'other', sameOnly = false) =>
  parts.reduce(
    (sum, part) =>
      sum +
      (sameOnly && !part.same ? 0 : part[side].replace(/\s+/g, '').length),
    0,
  );

/** The words that differ within a changed passage, or the passage as a whole. */
function refine(part: Part, steps: { left: number }): Part[] {
  if (part.one.trim() === '' || part.other.trim() === '') return [part];
  const [one, other] = [wordsOf(part.one), wordsOf(part.other)];
  const runs = commonRuns(...numbered(one, other), steps);
  if (!runs) return [part];
  const parts = partsOf(one, other, runs);
  // One change in one place is clear, however little is left around it.
  if (parts.filter(({ same }) => !same).length < 2) return parts;
  const longer = Math.max(lengthOf(parts, 'one'), lengthOf(parts, 'other'));
  const common = lengthOf(parts, 'one', true);
  return common < longer * ALIKE_ENOUGH ? [part] : parts;
}

/** Joins what is next to each other, and changes with no more than a space between them. */
function joined(parts: Part[]): Part[] {
  const all: Part[] = [];
  parts.forEach((part, index) => {
    const last = all.at(-1);
    const isGap =
      part.same &&
      last?.same === false &&
      parts[index + 1]?.same === false &&
      /^[^\S\n]*$/.test(part.one);
    const same = part.same && !isGap;
    if (last && last.same === same) {
      last.one += part.one;
      last.other += part.other;
    } else {
      all.push({ ...part, same });
    }
  });
  return all;
}

const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export function compareTexts(one: string, other: string): Comparison {
  const steps = { left: MOST_STEPS };
  const [oneLines, otherLines] = [linesOf(one), linesOf(other)];
  const runs = commonRuns(...numbered(oneLines, otherLines), steps);
  const parts = joined(
    partsOf(
      oneLines,
      otherLines,
      runs ?? sameEnds(oneLines, otherLines),
    ).flatMap((part) => (part.same ? [part] : refine(part, steps))),
  );
  const result: Comparison = { one: [], other: [], changes: 0 };
  for (const part of parts) {
    const change = part.same ? undefined : result.changes++;
    result.one.push({ text: part.one, change });
    result.other.push({ text: part.other, change });
  }
  return result;
}

/** What two lists begin and end with alike, for texts that are too different to compare. */
function sameEnds(one: string[], other: string[]): Run[] {
  const shorter = Math.min(one.length, other.length);
  let start = 0;
  while (start < shorter && one[start] === other[start]) start++;
  let end = 0;
  while (
    end < shorter - start &&
    one[one.length - 1 - end] === other[other.length - 1 - end]
  ) {
    end++;
  }
  const runs: Run[] = [
    [0, 0, start],
    [one.length - end, other.length - end, end],
  ];
  return runs.filter(([, , length]) => length > 0);
}
