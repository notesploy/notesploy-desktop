import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineStatus } from './offline/offline-mode';
import {
  ANNOUNCE_AFTER_MS,
  createStatusPill,
  PILL_DELAY_MS,
  pillFor,
  SAVED_SHOWN_MS,
  STATUS_ATTRIBUTE,
  UPDATING_DELAY_MS,
} from './status-pill';

const NOW = Date.UTC(2026, 0, 1);
const status = (more: Partial<OfflineStatus> = {}): OfflineStatus => ({
  offline: false,
  waiting: 0,
  attention: 0,
  ...more,
});
const pill = (more: Partial<OfflineStatus> = {}) => pillFor(status(more), NOW);

describe('pillFor', () => {
  it('shows nothing when everything is in order', () => {
    expect(pill()).toBeUndefined();
  });

  it('says how much is waiting while offline', () => {
    const offline = (waiting: number) =>
      pill({ offline: true, networkUp: false, waiting });
    expect(offline(0)?.text).toBe('You’re offline');
    expect(offline(1)?.text).toBe('You’re offline · 1 change waiting');
    expect(offline(3)?.text).toBe('You’re offline · 3 changes waiting');
    expect(offline(3)?.short).toBe('Offline · 3 waiting');
  });

  it('does not blame the network when there is one', () => {
    const unreachable = (waiting: number) =>
      pill({ offline: true, networkUp: true, waiting });
    expect(unreachable(0)?.text).toBe('Can’t reach Notesploy');
    expect(unreachable(2)?.text).toBe(
      'Can’t reach Notesploy · 2 changes waiting',
    );
    expect(unreachable(2)?.short).toBe('Can’t connect · 2 waiting');
  });

  it('tells when Notesploy is asked again', () => {
    const next = (nextTryAt?: number) =>
      pill({ offline: true, networkUp: true, nextTryAt })?.title;
    expect(next(NOW + 40_000)).toBe(
      'Next try in 40 seconds. Click for details.',
    );
    expect(next(NOW)).toBe('Trying now… Click for details.');
    expect(next()).toBe('Trying now… Click for details.');
  });

  it('says that a decision has to wait for the connection', () => {
    const held = (networkUp: boolean, attention: number) =>
      pill({ offline: true, networkUp, waiting: 2, attention });
    expect(held(false, 1)).toMatchObject({
      state: 'offline',
      text: 'You’re offline · 1 change needs your attention',
      short: 'Offline · 1 to review',
    });
    expect(held(true, 2)?.text).toBe(
      'Can’t reach Notesploy · 2 changes need your attention',
    );
  });

  it('asks for a sign-in when changes wait for one', () => {
    const waitingFor = (signInToSend: number) => pill({ signInToSend })?.text;
    expect(waitingFor(3)).toBe('3 changes are waiting. Sign in to send them.');
    expect(waitingFor(1)).toBe('1 change is waiting. Sign in to send it.');
  });

  it('puts a decision before what sends itself', () => {
    expect(pill({ waiting: 2, attention: 1 })).toEqual({
      state: 'attention',
      text: '1 change needs your attention · Review',
      short: '1 change · Review',
      title: 'Review this change',
    });
    expect(pill({ attention: 2 })?.text).toBe(
      '2 changes need your attention · Review',
    );
    expect(pill({ waiting: 2 })?.text).toBe('Sending 2 changes…');
  });

  it('does not say "sending" while nothing is being sent', () => {
    expect(pill({ waiting: 1, nextTryAt: NOW + 5 * 60_000 })).toEqual({
      state: 'paused',
      text: '1 change not sent yet',
      short: '1 not sent yet',
      title: 'Next try in 5 minutes. Click for details.',
    });
    expect(pill({ waiting: 1, nextTryAt: NOW - 1 })?.state).toBe('sending');
  });

  it('shows an update of the copy when there is nothing more important', () => {
    expect(pill({ updating: true })?.text).toBe('Updating offline copy…');
    expect(pill({ updating: true, waiting: 1 })?.state).toBe('sending');
  });
});

/** As much of a document as the note needs. */
class FakeElement extends EventTarget {
  attributes = new Map<string, string>();
  classes = new Set<string>();
  classList = { contains: (name: string) => this.classes.has(name) };
  children: FakeElement[] = [];
  parent: FakeElement | undefined;
  className = '';
  textContent = '';
  title = '';
  type = '';
  adoptedStyleSheets: unknown[] = [];
  root: FakeElement | undefined;
  constructor(public name = '') {
    super();
  }
  get isConnected() {
    return this.parent !== undefined;
  }
  attachShadow() {
    this.root = new FakeElement('#shadow');
    return this.root;
  }
  append(...added: FakeElement[]) {
    for (const child of added) child.parent = this;
    this.children.push(...added);
  }
  remove() {
    const { parent } = this;
    if (parent) parent.children = parent.children.filter((c) => c !== this);
    this.parent = undefined;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
}

describe('createStatusPill', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setup() {
    const html = new FakeElement('html');
    vi.stubGlobal('document', {
      documentElement: html,
      createElement: (name: string) => new FakeElement(name),
    });
    const styles = { text: '' };
    vi.stubGlobal(
      'CSSStyleSheet',
      class {
        replaceSync = (text: string) => void (styles.text = text);
      },
    );
    const onClick = vi.fn();
    const note = createStatusPill(onClick);
    const root = () => html.children[0]?.root;
    const button = () => root()?.children[0];
    return {
      html,
      note,
      onClick,
      styles,
      button,
      announcer: () => root()?.children[1],
      text: () => button()?.children[1].textContent,
      room: () => html.attributes.get(STATUS_ATTRIBUTE),
      report: (more: Partial<OfflineStatus> = {}) => note.update(status(more)),
    };
  }
  const pass = (ms: number) => vi.advanceTimersByTime(ms);

  it('waits a moment, then tells the page to make room', () => {
    const { report, text, room } = setup();
    report({ offline: true });
    pass(PILL_DELAY_MS - 1);
    expect(text()).toBeUndefined();
    // Before that, the web app may still compare the document with its own.
    expect(room()).toBeUndefined();
    pass(1);
    expect(text()).toBe('You’re offline');
    expect(room()).toBe('offline');
    report();
    expect(text()).toBeUndefined();
    expect(room()).toBeUndefined();
  });

  it('says nothing about a connection that is back at once', () => {
    const { report, text } = setup();
    report({ offline: true });
    pass(PILL_DELAY_MS - 1);
    report();
    pass(PILL_DELAY_MS);
    expect(text()).toBeUndefined();
  });

  it('looks and acts like a button', () => {
    const { report, button, onClick, styles } = setup();
    report({ attention: 1 });
    pass(PILL_DELAY_MS);
    button()?.dispatchEvent(new Event('click'));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(button()?.title).toBe('Review this change');
    expect(styles.text).toContain('cursor: pointer');
    expect(styles.text).toContain('button:hover { background: #eee8fb; }');
    expect(styles.text).toContain('button.dark:hover { background: #342747; }');
  });

  it('is announced beside the button, once it is in the page', () => {
    const { report, announcer, button } = setup();
    report({ offline: true });
    pass(PILL_DELAY_MS);
    expect(announcer()?.attributes.get('role')).toBe('status');
    expect(announcer()?.textContent).toBe('');
    pass(ANNOUNCE_AFTER_MS);
    expect(announcer()?.textContent).toBe('You’re offline');
    expect(button()?.children).not.toContain(announcer());
  });

  it('counts down in its title while the note stays the same', () => {
    const { report, button } = setup();
    report({ offline: true, nextTryAt: NOW + 60_000 });
    pass(PILL_DELAY_MS);
    expect(button()?.title).toContain('in 58 seconds');
    pass(30_000);
    button()?.dispatchEvent(new Event('pointerenter'));
    expect(button()?.title).toContain('in 28 seconds');
  });

  it('says that everything is saved, and then goes away', () => {
    const { report, text, room, note, button } = setup();
    report({ waiting: 2 });
    pass(PILL_DELAY_MS);
    report({ allSent: true });
    expect(text()).toBe('All changes are saved');
    // The page does not jump for these two seconds.
    expect(room()).toBe('sending');
    report();
    note.refresh();
    expect(text()).toBe('All changes are saved');
    expect(button()?.title).toBe('Show offline copy');
    pass(SAVED_SHOWN_MS);
    expect(text()).toBeUndefined();
    expect(room()).toBeUndefined();
  });

  it('claims that only when it is so', () => {
    const { report, text } = setup();
    // Signed out, or removed by the user: not sent.
    report({ waiting: 1 });
    pass(PILL_DELAY_MS);
    report();
    expect(text()).toBeUndefined();
    // Nobody has seen that anything was waiting.
    report({ waiting: 1 });
    report({ allSent: true });
    pass(PILL_DELAY_MS);
    expect(text()).toBeUndefined();
  });

  it('gives way when something new comes up', () => {
    const { report, text } = setup();
    report({ waiting: 1 });
    pass(PILL_DELAY_MS);
    report({ allSent: true });
    report({ offline: true });
    pass(SAVED_SHOWN_MS);
    expect(text()).toBe('You’re offline');
  });

  it('shows an update sooner, as somebody has asked for it', () => {
    const { report, text } = setup();
    report();
    pass(PILL_DELAY_MS);
    report({ updating: true });
    pass(UPDATING_DELAY_MS);
    expect(text()).toBe('Updating offline copy…');
  });

  it('but not in a page that has only just loaded', () => {
    const { report, text } = setup();
    report({ updating: true });
    pass(UPDATING_DELAY_MS);
    expect(text()).toBeUndefined();
    pass(PILL_DELAY_MS);
    expect(text()).toBe('Updating offline copy…');
  });

  it('follows the theme, with dots that can be seen on the dark one', () => {
    const { html, note, report, button, styles } = setup();
    report({ waiting: 1 });
    pass(PILL_DELAY_MS);
    expect(button()?.className).toBe('sending');
    html.classes.add('dark');
    note.refresh();
    expect(button()?.className).toBe('sending dark');
    expect(styles.text).toMatch(/\.dark\.sending span\.dot.*#b79af5/);
    expect(styles.text).toMatch(/\.dark\.attention span\.dot.*#f2703f/);
    expect(styles.text).toMatch(/\.dark span\.dot.*#afa1bf/);
  });

  it('is shorter in a narrow window', () => {
    const { report, button, styles } = setup();
    report({ offline: true, waiting: 2 });
    pass(PILL_DELAY_MS);
    const [, long, short] = button()?.children ?? [];
    expect([long.className, short.className]).toEqual(['long', 'short']);
    expect(short.textContent).toBe('Offline · 2 waiting');
    expect(styles.text).toMatch(
      /@media \(width < 1024px\) \{\s*span\.long \{ display: none; \}\s*span\.short \{ display: inline; \}/,
    );
  });
});
