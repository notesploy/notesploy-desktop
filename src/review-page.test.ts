import { describe, expect, it } from 'vitest';
import {
  describeDifference,
  differencesText,
  parseReviewRequest,
  renderReviewPage,
  reviewPageUrl,
} from './review-page';

describe('parseReviewRequest', () => {
  it.each([
    { type: 'ready' },
    { type: 'close' },
    { type: 'step', by: 1 },
    { type: 'step', by: -1 },
    { type: 'press', version: 3, choice: 'both' },
    { type: 'copy', version: 3, pane: 0 },
  ])('takes %j', (request) => {
    expect(parseReviewRequest({ ...request, extra: 'x' })).toEqual(request);
  });

  it.each([
    undefined,
    null,
    'close',
    {},
    { type: 'open' },
    { type: 'step', by: 2 },
    { type: 'step' },
    { type: 'press', version: '3', choice: 'both' },
    { type: 'press', version: 3, choice: 'constructor' },
    { type: 'press', version: 3 },
    { type: 'copy', version: 3, pane: 2 },
    { type: 'copy', version: 0.5, pane: 0 },
  ])('refuses %j', (value) => {
    expect(parseReviewRequest(value)).toBeUndefined();
  });
});

describe('the page', () => {
  it('runs no script and loads nothing', () => {
    const page = renderReviewPage(false);
    expect(page).toContain(
      `content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"`,
    );
    expect(page).not.toMatch(/<script|\son\w+=|https?:|url\(/i);
    expect(decodeURIComponent(reviewPageUrl(false))).toContain(page);
  });

  it('starts in the colours of the app', () => {
    expect(renderReviewPage(true)).toContain('<html lang="en" class="dark">');
    expect(renderReviewPage(false)).toContain('<html lang="en">');
  });

  it('has a name for every button, or gets one with the question', () => {
    const buttons = renderReviewPage(false).match(/<button.*?<\/button>/g);
    expect(buttons).toHaveLength(5);
    for (const button of buttons ?? []) {
      expect(button).toMatch(/type="button"/);
      expect(button).toMatch(/>[A-Z][a-z]+<|id="leave"/);
    }
  });
});

describe('differences in words', () => {
  it('counts them', () => {
    expect(differencesText(0)).toBe('Both versions are the same');
    expect(differencesText(1)).toBe('1 difference');
    expect(differencesText(12)).toBe('12 differences');
  });

  it('reads out what each version has there', () => {
    expect(
      describeDifference(2, 3, [
        ['Your version', ' green\n tea '],
        ['The other version', ''],
      ]),
    ).toBe(
      'Difference 2 of 3. Your version: green tea The other version has nothing here.',
    );
    expect(
      describeDifference(1, 1, [
        ['Your version', '\n\n'],
        ['The other version', 'x'.repeat(300)],
      ]),
    ).toBe(
      `Difference 1 of 1. Your version has only space here. The other version: ${'x'.repeat(200)}…`,
    );
  });
});
