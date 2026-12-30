import { describe, expect, it } from 'vitest';
import { compareTexts, type Piece } from './text-diff';

/** The text with the differences in brackets. */
const marked = (pieces: Piece[]) =>
  pieces
    .map(({ text, change }) => (change === undefined ? text : `[${text}]`))
    .join('');

const whole = (pieces: Piece[]) => pieces.map(({ text }) => text).join('');

function compare(one: string, other: string) {
  const result = compareTexts(one, other);
  // Whatever is marked, both texts are there in full.
  expect(whole(result.one)).toBe(one);
  expect(whole(result.other)).toBe(other);
  // Every difference has its place in both, in the same order.
  const numbers = (pieces: Piece[]) =>
    pieces.map(({ change }) => change).filter((change) => change !== undefined);
  const expected = Array.from({ length: result.changes }, (_, index) => index);
  expect(numbers(result.one)).toEqual(expected);
  expect(numbers(result.other)).toEqual(expected);
  return [marked(result.one), marked(result.other)];
}

/** The same numbers on every run. */
function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

describe('compareTexts', () => {
  it('marks the words that differ, not the whole line', () => {
    expect(
      compare(
        'Buy green tea and bread.\nCall Ada.',
        'Buy black tea and bread.\nCall Ada.',
      ),
    ).toEqual([
      'Buy [green] tea and bread.\nCall Ada.',
      'Buy [black] tea and bread.\nCall Ada.',
    ]);
  });

  it('marks where something is missing', () => {
    expect(compare('One\nTwo\nThree\n', 'One\nThree\n')).toEqual([
      'One\n[Two\n]Three\n',
      'One\n[]Three\n',
    ]);
    expect(compare('Tea', 'Tea with milk')).toEqual([
      'Tea[]',
      'Tea[ with milk]',
    ]);
  });

  it('finds nothing in equal texts', () => {
    expect(compareTexts('Same\ntext', 'Same\ntext').changes).toBe(0);
    expect(compareTexts('', '')).toEqual({ one: [], other: [], changes: 0 });
  });

  it('takes an empty version for one difference', () => {
    expect(compare('', 'All of it\nand more')).toEqual([
      '[]',
      '[All of it\nand more]',
    ]);
  });

  it('marks neighbouring words together', () => {
    expect(
      compare(
        'We meet on Monday morning at the old station.',
        'We meet on Friday evening at the old station.',
      ),
    ).toEqual([
      'We meet on [Monday morning] at the old station.',
      'We meet on [Friday evening] at the old station.',
    ]);
  });

  it('marks a sentence as a whole when hardly a word is the same', () => {
    const [one] = compare(
      'The kettle is on the stove, and the water boils.',
      'Yesterday Ben walked to the harbour with his sister.',
    );
    expect(one).toBe('[The kettle is on the stove, and the water boils.]');
  });

  it('works without spaces between the words, and keeps emojis whole', () => {
    const [one, other] = compare(
      '私は緑茶を飲みます。',
      '私は紅茶を飲みます。',
    );
    expect(one).toMatch(/^私は\[.+\]を飲みます。$/);
    expect(other).toMatch(/^私は\[.+\]を飲みます。$/);
    expect(compare('We are 👨‍👩‍👧 here', 'We are 👨‍👩‍👦 here')).toEqual([
      'We are [👨‍👩‍👧] here',
      'We are [👨‍👩‍👦] here',
    ]);
  });

  it('is right about texts of all kinds', () => {
    const random = randomFrom(7);
    const words = [
      'tea',
      'a',
      'milk',
      '\n',
      ' ',
      ' ',
      '.',
      '\n\n',
      'Ada',
      '🙂',
    ];
    const text = (length: number) =>
      Array.from(
        { length },
        () => words[Math.floor(random() * words.length)],
      ).join('');
    for (let round = 0; round < 300; round++) {
      const start = text(random() * 30);
      const end = text(random() * 30);
      compare(
        start + text(random() * 20) + end,
        start + text(random() * 20) + end,
      );
    }
  });

  it.each([
    [
      'a long note with changes all over',
      (random: () => number) => {
        const one = Array.from(
          { length: 9_000 },
          (_, index) => `w${index % 700}${index % 40 === 0 ? '\n' : ''}`,
        );
        const other = one.map((word) => (random() < 0.05 ? `${word}x` : word));
        return [one.join(' '), other.join(' ')];
      },
    ],
    [
      'two long notes with nothing in common',
      (random: () => number) =>
        [1, 2].map((side) =>
          Array.from(
            { length: 12_000 },
            () => `${side}${Math.floor(random() * 90)}`,
          ).join(' '),
        ),
    ],
    [
      'thousands of short lines in another order',
      (random: () => number) =>
        [1, 2].map(() =>
          Array.from({ length: 16_000 }, () => Math.floor(random() * 90)).join(
            '\n',
          ),
        ),
    ],
    [
      'one line without any space',
      () => [
        '字'.repeat(50_000),
        `${'字'.repeat(25_000)}新${'字'.repeat(24_999)}`,
      ],
    ],
  ])('takes no time that anybody notices: %s', (_name, make) => {
    const [one, other] = make(randomFrom(3)).map((text) =>
      text.slice(0, 50_000),
    );
    const before = performance.now();
    const { changes } = compareTexts(one, other);
    // Far more than it takes, for a busy computer.
    expect(performance.now() - before).toBeLessThan(1_500);
    expect(changes).toBeGreaterThan(0);
  });
});
