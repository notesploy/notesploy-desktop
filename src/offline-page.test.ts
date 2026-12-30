import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectOfflinePage,
  OPENING_LIMIT_MS,
  offlinePageUrl,
  renderOfflinePage,
  retryDelay,
  TRYING_SHOWN_MS,
  type OfflinePageOptions,
  type OfflineProblem,
  type RetryAnswer,
} from './offline-page';

const APP = 'https://app.notesploy.com/';

const render = (options: Partial<OfflinePageOptions> = {}) =>
  renderOfflinePage({
    appUrl: APP,
    dark: false,
    problem: 'unreachable',
    ...options,
  });

describe('renderOfflinePage', () => {
  it.each<[OfflineProblem, string, string]>([
    ['offline', 'You’re offline', 'when your connection is back'],
    ['unreachable', 'Can’t reach Notesploy', 'We’ll keep trying.'],
    ['server', 'Can’t reach Notesploy', 'Your internet works.'],
    ['crash', 'This page stopped working', 'Your saved notes are safe.'],
  ])('says what is wrong: %s', (problem, title, detail) => {
    const html = render({ problem });
    expect(html).toContain(`<h1 id="title">${title}</h1>`);
    expect(html).toContain(detail);
    expect(html.toLowerCase()).not.toContain('fail');
  });

  it('blames the internet only when that is certain', () => {
    expect(render()).not.toMatch(/internet|offline</i);
    expect(render({ problem: 'crash' })).not.toMatch(/internet|connection/i);
  });

  it('runs no script and loads nothing from the network', () => {
    const html = render();
    expect(html).not.toMatch(/<(link|img|iframe|script)/i);
    expect(html).toContain(
      `content="default-src 'none'; style-src 'unsafe-inline';`,
    );
  });

  it('looks like Notesploy, in the light and the dark theme', () => {
    const html = render();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<svg class="logo"');
    expect(html).toContain('--accent: #623cad');
    expect(render({ dark: true })).toContain('<html lang="en" class="dark">');
  });

  it('gives the button the focus, as each new page loses it', () => {
    expect(render()).toMatch(/<button[^>]* id="retry" autofocus>/);
    expect(render({ button: 'Open Library' })).toContain('>Open Library<');
  });

  it('reserves 40px at the top to move the window', () => {
    const html = render();
    expect(html).toContain('padding-top: 40px');
    expect(html).toMatch(/\.drag \{[^}]*height: 40px;[^}]*app-region: drag/s);
  });

  it('keeps a hostile address inside its attribute', () => {
    const html = render({ appUrl: `${APP}?"><script>alert(1)</script>&x` });
    expect(html).not.toContain('<script');
    expect(html).toContain('?&quot;&gt;&lt;script&gt;');
  });

  it('becomes a data: URL that decodes back to the page', () => {
    const options = {
      appUrl: APP,
      dark: true,
      problem: 'offline',
      attempt: 1,
    } as const;
    const prefix = 'data:text/html;charset=utf-8,';
    const url = offlinePageUrl(options);
    expect(url.startsWith(prefix)).toBe(true);
    expect(decodeURIComponent(url.slice(prefix.length))).toBe(
      renderOfflinePage(options),
    );
  });
});

describe('retryDelay', () => {
  it('doubles from 15 seconds up to 2 minutes', () => {
    expect([0, 1, 2, 3, 9].map(retryDelay)).toEqual([
      15_000, 30_000, 60_000, 120_000, 120_000,
    ]);
  });
});

class FakeElement extends EventTarget {
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  constructor(public textContent = '') {
    super();
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
}

describe('connectOfflinePage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function open(problem: OfflineProblem = 'unreachable', attempt = 0) {
    const elements = {
      'notesploy-offline': new FakeElement(),
      title: new FakeElement('the title'),
      detail: new FakeElement('the detail'),
      retry: new FakeElement(),
      label: new FakeElement('Try again'),
      next: new FakeElement(),
      status: new FakeElement(),
    };
    elements['notesploy-offline'].dataset = {
      problem,
      attempt: String(attempt),
      appUrl: APP,
    };
    const page = Object.assign(new EventTarget(), {
      location: { protocol: 'data:', href: 'data:,' },
    });
    vi.stubGlobal('window', page);
    vi.stubGlobal('document', {
      getElementById: (id: keyof typeof elements) => elements[id] ?? null,
    });
    const retry = vi.fn(
      async (): Promise<RetryAnswer | undefined> => 'unreachable',
    );
    connectOfflinePage({ retry });
    const text = (id: keyof typeof elements) => elements[id].textContent;
    return {
      page,
      retry,
      text,
      click: () => elements.retry.dispatchEvent(new Event('click')),
      isBusy: () => elements.retry.attributes.has('aria-disabled'),
      hear: (event: string) => page.dispatchEvent(new Event(event)),
    };
  }
  const pass = (seconds: number) =>
    vi.advanceTimersByTimeAsync(seconds * 1_000);
  const answered = () => vi.advanceTimersByTimeAsync(TRYING_SHOWN_MS);

  it('counts down to the next try', async () => {
    const { text, retry } = open();
    expect(text('next')).toBe('Next try in 15 seconds.');
    await pass(5);
    expect(text('next')).toBe('Next try in 10 seconds.');
    expect(retry).not.toHaveBeenCalled();
    await pass(10);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('says that the last try led nowhere, and waits longer each time', async () => {
    const { text, retry } = open('unreachable', 1);
    expect(text('next')).toBe('Still no answer. Next try in 30 seconds.');
    expect(text('status')).toBe('Still no answer. Next try in 30 seconds.');
    await pass(30);
    await answered();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(text('next')).toBe('Still no answer. Next try in 60 seconds.');
  });

  it('shows at once that the button works', async () => {
    const { text, click, isBusy, retry } = open();
    let answer = (_answer: RetryAnswer) => {};
    retry.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    click();
    expect(text('label')).toBe('Trying…');
    expect(text('next')).toBe('');
    expect(isBusy()).toBe(true);
    // One try at a time.
    click();
    await pass(20);
    expect(retry).toHaveBeenCalledTimes(1);
    answer('unreachable');
    await pass(0);
    expect(text('label')).toBe('Try again');
    expect(isBusy()).toBe(false);
    // Asked for by hand, it does not make the next wait longer.
    expect(text('next')).toBe('Still no answer. Next try in 15 seconds.');
  });

  it('shows even a try that is over at once', async () => {
    const { text, click } = open();
    click();
    await vi.advanceTimersByTimeAsync(TRYING_SHOWN_MS - 1);
    expect(text('label')).toBe('Trying…');
    await pass(1);
    expect(text('label')).toBe('Try again');
  });

  it('says it when the reason turns out to be another one', async () => {
    const { text, click, retry } = open();
    retry.mockResolvedValueOnce('server');
    click();
    await answered();
    expect(text('detail')).toContain('Your internet works.');
    retry.mockResolvedValueOnce('offline');
    click();
    await answered();
    expect(text('title')).toBe('You’re offline');
    expect(text('next')).toBe('Still offline. Next try in 15 seconds.');
  });

  it('stays until the app is there', async () => {
    const { text, click, retry, isBusy, page } = open();
    retry.mockResolvedValueOnce('opening');
    click();
    await answered();
    expect(text('label')).toBe('Opening…');
    expect(isBusy()).toBe(true);
    expect(page.location.href).toBe('data:,');
    // Nothing came after all, and nobody has replaced this page.
    await vi.advanceTimersByTimeAsync(OPENING_LIMIT_MS);
    expect(text('label')).toBe('Try again');
    expect(text('next')).toContain('Next try in');
  });

  it.each([
    ['has no answer', async () => undefined],
    ['is gone', () => Promise.reject(new Error('No handler'))],
  ])('goes to the app by itself when the shell %s', async (_name, answer) => {
    const { click, retry, page } = open();
    retry.mockImplementationOnce(answer);
    click();
    await answered();
    expect(page.location.href).toBe(APP);
  });

  it('notices when the network goes and when it comes back', async () => {
    const { text, hear, retry } = open();
    hear('offline');
    expect(text('title')).toBe('You’re offline');
    expect(retry).not.toHaveBeenCalled();
    hear('online');
    expect(retry).toHaveBeenCalledTimes(1);
    expect(text('label')).toBe('Trying…');
  });

  it('tries once more when the network came back during a try', async () => {
    const { click, hear, retry } = open('offline');
    retry.mockResolvedValueOnce('offline');
    click();
    hear('online');
    expect(retry).toHaveBeenCalledTimes(1);
    await answered();
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('tries at once after the computer has slept', async () => {
    const { retry } = open();
    vi.setSystemTime(Date.now() + 60 * 60_000);
    await pass(1);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('never opens a page that crashes by itself', async () => {
    const { text, hear, click, retry } = open('crash');
    hear('online');
    await pass(10 * 60);
    expect(retry).not.toHaveBeenCalled();
    expect(text('next')).toBe('');
    click();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('leaves every other page alone', () => {
    vi.stubGlobal('window', { location: { protocol: 'https:' } });
    expect(() => connectOfflinePage({ retry: vi.fn() })).not.toThrow();
    vi.stubGlobal('window', { location: { protocol: 'data:' } });
    vi.stubGlobal('document', { getElementById: () => null });
    expect(() => connectOfflinePage({ retry: vi.fn() })).not.toThrow();
  });
});
