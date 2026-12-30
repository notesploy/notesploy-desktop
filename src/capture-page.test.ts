import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOSE_AFTER_MS,
  capturePageUrl,
  connectCaptureForm,
  connectionLine,
  ENTER_RESTS_MS,
  NOT_KEPT,
  renderCapturePage,
  type CapturePageOptions,
  type CaptureReply,
  type CaptureShow,
} from './capture-page';

const LINK = 'https://example.com/a';
const PASSAGE = 'A passage that is long enough to keep.';
const SAVED: CaptureReply = {
  state: 'saved',
  title: 'Saved',
  text: 'Your notes are being prepared.',
  canOpen: true,
};
const KEPT: CaptureReply = { ...SAVED, canOpen: false };

const options = (
  text = '',
  more: Partial<CapturePageOptions> = {},
): CapturePageOptions => ({
  start: { text },
  dark: false,
  connection: '',
  isMac: false,
  ...more,
});

describe('renderCapturePage', () => {
  it('shows what was on the clipboard as text, never as markup', () => {
    const page = renderCapturePage(
      options('</textarea><img src=x onerror=alert(1)>&amp;', {
        connection: '"><img src=y>',
      }),
    );
    expect(page).not.toContain('<img');
    expect(page).toContain(
      '&lt;/textarea&gt;&lt;img src=x onerror=alert(1)&gt;&amp;amp;',
    );
  });

  it('does not call the user offline when there is a network', () => {
    expect(connectionLine('online')).toBe('');
    expect(connectionLine('offline')).toMatch(/^You’re offline\. /);
    const line = connectionLine('unreachable');
    expect(line).toMatch(/^Can’t reach Notesploy\. /);
    expect(renderCapturePage(options('', { connection: line }))).toContain(
      line,
    );
  });

  it('allows no script of its own', () => {
    const page = renderCapturePage(options('', { dark: true }));
    expect(page).toContain("default-src 'none'");
    expect(page).not.toContain('<script');
    expect(page).toContain('class="dark"');
  });

  it('keeps an empty line at the start of a text', () => {
    // The HTML parser drops the first line break in a textarea.
    expect(renderCapturePage(options('\nTea'))).toContain(
      '>\n\nTea</textarea>',
    );
  });

  it('is asked for as it is, whatever half characters are in it', () => {
    expect(() => capturePageUrl(options('cut \uD83D'))).not.toThrow();
  });
});

describe('connectionLine', () => {
  it('says nothing while all is well, and whose fault it is otherwise', () => {
    expect(connectionLine('online')).toBe('');
    expect(connectionLine('offline')).toContain('You’re offline.');
    expect(connectionLine('unreachable')).toContain('Can’t reach Notesploy.');
  });
});

/** As much of an element as the form uses. */
class FakeElement extends EventTarget {
  hidden = false;
  disabled = false;
  readOnly = false;
  className = '';
  textContent = '';
  value = '';
  defaultValue = '';
  scrollTop = 0;
  isSelected = false;
  dataset: Record<string, string> = {};
  readonly attributes = new Set<string>();
  readonly classList = {
    toggle: (name: string, on: boolean) => (this.className = on ? name : ''),
  };
  setAttribute = (name: string) => void this.attributes.add(name);
  removeAttribute = (name: string) => void this.attributes.delete(name);
  select = () => (this.isSelected = true);
  focus = () => setFocused(this);
}
let focused: FakeElement | undefined;
const setFocused = (element: FakeElement) => void (focused = element);

const unescape = (html: string) =>
  html
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');

/** The form in its window. Every control comes from the page, so none can be missing there. */
function openForm(
  page: Partial<CapturePageOptions> & { text?: string } = {},
  protocol = 'data:',
) {
  const { text = '', ...more } = page;
  const html = renderCapturePage(options(text, more));
  const elements = new Map<string, FakeElement>();
  for (const [tag, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const element = new FakeElement();
    element.hidden = tag.endsWith(' hidden>');
    const connection = /data-connection="([^"]*)"/.exec(tag)?.[1];
    if (connection !== undefined) {
      element.dataset.connection = unescape(connection);
    }
    elements.set(id, element);
  }
  const get = (id: string) => {
    const element = elements.get(id);
    if (!element) throw new Error(`There is no ${id} in the page.`);
    return element;
  };
  const field = get('text');
  field.value = field.defaultValue = unescape(
    /<textarea[^>]*>\n([^]*)<\/textarea>/.exec(html)?.[1] ?? '',
  );
  get('message').textContent = unescape(
    /id="message"[^>]*>([^<]*)</.exec(html)?.[1] ?? '',
  );

  const root = new FakeElement();
  const window = Object.assign(new EventTarget(), { location: { protocol } });
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', {
    getElementById: (id: string) => elements.get(id) ?? null,
    documentElement: root,
  });

  let answer: (reply: CaptureReply) => void = () => {};
  let refuseToAnswer: () => void = () => {};
  let show: (show: CaptureShow) => void = () => {};
  const save = vi.fn(
    (_value: { text: string; linkOnly: boolean }) =>
      new Promise<CaptureReply>((resolve, reject) => {
        answer = resolve;
        refuseToAnswer = () => reject(new Error('gone'));
      }),
  );
  const typed = vi.fn();
  const finish = vi.fn();
  connectCaptureForm({
    save,
    typed,
    finish,
    onShow: (listener) => (show = listener),
  });

  const fire = (target: EventTarget, type: string, details: object = {}) => {
    const event = Object.assign(new Event(type, { cancelable: true }), details);
    target.dispatchEvent(event);
    return event;
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  return {
    get,
    root,
    field,
    save,
    typed,
    finish,
    show: (what: CaptureShow) => show(what),
    message: () => get('message').textContent,
    write(value: string) {
      field.value = value;
      fire(field, 'input');
    },
    /** The window sees a key before the control does. A button is clicked by Enter. */
    press(key: string, details: object = {}) {
      const event = fire(window, 'keydown', { key, ...details });
      if (event.defaultPrevented) return event;
      if (focused === field) return fire(field, 'keydown', { key, ...details });
      if (key === 'Enter' && focused) fire(focused, 'click', { detail: 0 });
      return event;
    },
    click: (id: string) => {
      if (id === 'save') fire(get('notesploy-capture'), 'submit');
      else fire(get(id), 'click', { detail: 1 });
    },
    move: (screenX: number) =>
      fire(window, 'pointermove', { screenX, screenY: 0 }),
    leave: () => fire(root, 'pointerleave'),
    /** Whether the browser would let the window go without a question. */
    mayClose: () => !fire(window, 'beforeunload').defaultPrevented,
    async answer(reply: CaptureReply) {
      answer(reply);
      await settle();
    },
    async breakDown() {
      refuseToAnswer();
      await settle();
    },
  };
}

describe('the quick capture form', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    focused = undefined;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('leaves the pages of the web app alone', () => {
    const { typed } = openForm({}, 'https:');
    expect(typed).not.toHaveBeenCalled();
    expect(focused).toBeUndefined();
  });

  it('is ready to type in, over what was copied', () => {
    const { field, typed } = openForm({ text: LINK });
    expect(focused).toBe(field);
    expect(field.isSelected).toBe(true);
    expect(typed).toHaveBeenCalledWith(false);
  });

  it('says which key saves, and offers the link alone where there is one', () => {
    const form = openForm({ text: LINK });
    const seen = () =>
      ['link-key', 'text-key', 'link-only'].filter(
        (id) => !form.get(id).hidden,
      );
    expect(seen()).toEqual(['link-key', 'link-only']);
    form.write('A thought');
    expect(seen()).toEqual(['text-key']);
    form.write(`A thought about ${LINK}`);
    expect(seen()).toEqual(['text-key', 'link-only']);
    form.write(LINK);
    expect(seen()).toEqual(['link-key', 'link-only']);
    // The page itself starts out the same way.
    expect(renderCapturePage(options(LINK))).toContain('id="text-key" hidden');
    expect(renderCapturePage(options())).toContain('id="link-only" hidden');
    expect(renderCapturePage(options('', { isMac: true }))).toContain('⌘');
  });

  describe('Enter', () => {
    it('saves a lone link', () => {
      const { press, save } = openForm({ text: LINK });
      expect(press('Enter').defaultPrevented).toBe(true);
      expect(save).toHaveBeenCalledWith({ text: LINK, linkOnly: false });
    });

    it('makes a new line in text, where Ctrl+Enter saves', () => {
      const { press, save } = openForm({ text: PASSAGE });
      expect(press('Enter').defaultPrevented).toBe(false);
      expect(save).not.toHaveBeenCalled();
      press('Enter', { ctrlKey: true });
      expect(save).toHaveBeenCalledOnce();
    });

    it('saves with the key of a Mac, too', () => {
      const { press, save } = openForm({ text: PASSAGE, isMac: true });
      press('Enter', { metaKey: true });
      expect(save).toHaveBeenCalledOnce();
    });

    it.each([
      ['with Shift', { shiftKey: true }],
      ['that ends a word in an input method', { isComposing: true }],
      ['that is held down', { repeat: true }],
    ])('does not save %s', (_, details) => {
      const { press, save } = openForm({ text: LINK });
      press('Enter', details);
      expect(save).not.toHaveBeenCalled();
    });

    it('saves only once', () => {
      const { press, save, click } = openForm({ text: LINK });
      press('Enter');
      press('Enter');
      click('save');
      expect(save).toHaveBeenCalledOnce();
    });
  });

  it('asks before text of the user’s own is lost, and only then', async () => {
    const form = openForm({ text: LINK });
    expect(form.mayClose()).toBe(true);
    form.write('My own words');
    expect(form.typed).toHaveBeenLastCalledWith(true);
    expect(form.mayClose()).toBe(false);
    // Emptied, or back to what was copied: nothing to lose.
    form.write('  ');
    expect(form.mayClose()).toBe(true);
    form.write(LINK);
    expect(form.typed).toHaveBeenLastCalledWith(false);

    form.write(PASSAGE);
    form.click('save');
    // It is with the main process now, which brings it back if it has to.
    expect(form.mayClose()).toBe(true);
    await form.answer({ state: 'refused', message: 'No.' });
    expect(form.mayClose()).toBe(false);
  });

  describe('a refusal', () => {
    it('is shown in the form, with the text kept, until the user goes on', async () => {
      const form = openForm({ text: LINK });
      form.press('Enter');
      expect(form.field.readOnly).toBe(true);
      expect(form.get('save').textContent).toBe('Saving…');
      await form.answer({ state: 'refused', message: 'No notes left.' });
      expect(form.message()).toBe('No notes left.');
      expect(form.get('message').className).toBe('bad');
      expect(form.field.attributes.has('aria-invalid')).toBe(true);
      expect(form.field.value).toBe(LINK);
      expect(form.field.readOnly).toBe(false);
      expect(form.get('save').textContent).toBe('Save');
      expect(focused).toBe(form.field);

      form.write(`${LINK}/b`);
      expect(form.message()).toBe('');
      expect(form.field.attributes.has('aria-invalid')).toBe(false);
    });

    it('leaves "Save link only" to try', async () => {
      const form = openForm({ text: LINK });
      form.press('Enter');
      await form.answer({ state: 'refused', message: 'No notes left.' });
      form.click('link-only');
      expect(form.save).toHaveBeenLastCalledWith({
        text: LINK,
        linkOnly: true,
      });
    });

    it('is assumed when there is no answer at all', async () => {
      const form = openForm({ text: LINK });
      form.press('Enter');
      await form.breakDown();
      expect(form.message()).toBe(NOT_KEPT);
    });
  });

  describe('once it has saved', () => {
    async function saved(reply = SAVED) {
      const form = openForm({ text: LINK });
      form.write(PASSAGE);
      form.press('Enter', { ctrlKey: true });
      await form.answer(reply);
      return form;
    }

    it('says so in place of the fields, with one thing to do', async () => {
      const form = await saved();
      expect(form.get('notesploy-capture').hidden).toBe(true);
      expect(form.get('done').hidden).toBe(false);
      expect(form.get('done-title').textContent).toBe('Saved');
      expect(form.get('done-text').textContent).toBe(
        'Your notes are being prepared.',
      );
      expect(form.get('close').hidden).toBe(true);
      expect(focused).toBe(form.get('open'));
      expect(form.typed).toHaveBeenLastCalledWith(false);
      form.click('open');
      expect(form.finish).toHaveBeenCalledWith('open');
    });

    it('has nothing to open while it waits on this computer', async () => {
      const form = await saved(KEPT);
      expect(form.get('open').hidden).toBe(true);
      expect(focused).toBe(form.get('close'));
      form.press('Enter');
      expect(form.finish).toHaveBeenCalledWith('close');
    });

    it('closes by itself', async () => {
      const form = await saved();
      await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS - 1);
      expect(form.finish).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(form.finish).toHaveBeenCalledWith('close');
    });

    it('stays while the user is at it', async () => {
      const form = await saved();
      // The pointer has not moved; the page has, under it.
      form.move(10);
      form.move(10);
      form.move(11);
      await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS * 4);
      expect(form.finish).not.toHaveBeenCalled();
      form.leave();
      await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS);
      expect(form.finish).toHaveBeenCalledOnce();
    });

    it('does not open the note for an Enter that was meant to save', async () => {
      const form = await saved();
      form.press('Enter', { repeat: true });
      form.press('Enter');
      expect(form.finish).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(ENTER_RESTS_MS);
      form.press('Enter');
      expect(form.finish).toHaveBeenCalledWith('open');
    });

    it('starts over with something new', async () => {
      const form = await saved();
      form.show({ type: 'start', start: { text: LINK } });
      expect(form.get('done').hidden).toBe(true);
      expect(form.get('notesploy-capture').hidden).toBe(false);
      expect(form.field.value).toBe(LINK);
      expect(focused).toBe(form.field);
      await vi.advanceTimersByTimeAsync(CLOSE_AFTER_MS * 2);
      expect(form.finish).not.toHaveBeenCalled();
      form.press('Enter');
      expect(form.save).toHaveBeenLastCalledWith({
        text: LINK,
        linkOnly: false,
      });
    });
  });

  it('takes something new only while it holds nothing of the user’s own', () => {
    const form = openForm({ text: LINK });
    form.show({ type: 'start', start: { text: '', notice: 'A picture.' } });
    expect(form.field.value).toBe('');
    expect(form.message()).toBe('A picture.');
    expect(form.get('message').className).toBe('note');
    expect(form.field.attributes.has('aria-invalid')).toBe(false);

    form.write(PASSAGE);
    form.show({ type: 'start', start: { text: LINK } });
    expect(form.field.value).toBe(PASSAGE);
    form.show({ type: 'notice', text: 'Not added.' });
    expect(form.message()).toBe('Not added.');
    expect(form.get('message').className).toBe('note');
  });

  it('shows a lost connection quietly, and never over something else', () => {
    const line = connectionLine('offline');
    const form = openForm({ connection: line });
    expect(form.message()).toBe(line);
    expect(form.get('message').className).toBe('');
    form.show({ type: 'connection', line: '' });
    expect(form.message()).toBe('');

    form.show({ type: 'notice', text: 'Not added.' });
    form.show({ type: 'connection', line });
    expect(form.message()).toBe('Not added.');
    form.write('A');
    expect(form.message()).toBe(line);
  });

  it('follows the theme', () => {
    const { root, show } = openForm();
    show({ type: 'theme', dark: true });
    expect(root.className).toBe('dark');
    show({ type: 'theme', dark: false });
    expect(root.className).toBe('');
  });
});
