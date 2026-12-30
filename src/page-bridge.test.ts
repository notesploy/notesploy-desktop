import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installPageBridge,
  parseNotification,
  parseSavedNote,
  type PageBridge,
} from './page-bridge';
import { FROM_HEADER, KEPT_HEADER, TRIED_HEADER } from './offline/responder';
import { encodeActionData } from './offline/router-data';

const ORIGIN = 'https://app.notesploy.com';
const NOTE = '/library/t/11111111-1111-4111-8111-111111111111.data';

const fromApp = (status = 200) =>
  new Response('[]', { status, headers: { 'x-remix-response': 'yes' } });
const badGateway = () => new Response('<h1>Bad gateway</h1>', { status: 502 });
const failedToFetch = () => Promise.reject(new TypeError('Failed to fetch'));

function setup(options: { local?: boolean; stored?: string } = {}) {
  const network = vi.fn<typeof fetch>();
  const isKeptHere = async () => options.local ?? true;
  const bridge = {
    requestFailed: vi.fn<PageBridge['requestFailed']>(isKeptHere),
    storedNote: vi.fn<PageBridge['storedNote']>(async () => options.stored),
    refresh: vi.fn(),
    saveRefused: vi.fn<PageBridge['saveRefused']>(isKeptHere),
    noteSaved: vi.fn<PageBridge['noteSaved']>(),
    keepOpenNotes: vi.fn<PageBridge['keepOpenNotes']>(async () => undefined),
    notify: vi.fn(),
    signOut: vi.fn<PageBridge['signOut']>(async () => undefined),
  } satisfies PageBridge;
  const editor = { isOpen: false };
  class ServiceWorkerRegistration {
    showNotification(_title: string, _options?: object) {
      return Promise.reject(new Error('Electron shows none of these.'));
    }
  }
  const native = vi.fn();
  class Notification {
    static permission = 'granted';
    static requestPermission = async () => 'granted';
    constructor(title: string, options?: object) {
      native(title, options);
    }
  }
  const page = {
    location: { href: `${ORIGIN}/library`, origin: ORIGIN },
    addEventListener:
      vi.fn<(name: string, listener: (event: object) => void) => void>(),
    fetch: network as typeof fetch,
    ServiceWorkerRegistration,
    Notification,
  };
  class Element {
    closest = () => ({ getAttribute: () => 'n' });
  }
  const inputs: ((event: object) => void)[] = [];
  vi.stubGlobal('window', page);
  vi.stubGlobal('Element', Element);
  vi.stubGlobal('document', {
    querySelector: () => (editor.isOpen ? new Element() : null),
    addEventListener: (
      _name: 'beforeinput',
      listener: (event: object) => void,
    ) => inputs.push(listener),
  });
  installPageBridge(bridge);
  const typeInNote = () => {
    for (const listener of inputs) listener({ target: new Element() });
  };
  return { page, network, bridge, editor, native, typeInNote };
}

const headersOf = ([input, init]: Parameters<typeof fetch>) =>
  new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );

const save = (intent = 'note') =>
  new URLSearchParams({ intent, noteId: 'n', text: 'Hello' });

describe('installPageBridge', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not depend on anything outside itself, as it is sent to the page as text', async () => {
    const { page, network, bridge } = setup();
    page.fetch = network;
    const copy = new Function(
      `return (${installPageBridge.toString()})`,
    )() as typeof installPageBridge;
    copy(bridge);
    network.mockImplementationOnce(failedToFetch);
    network.mockResolvedValueOnce(fromApp());
    expect((await page.fetch('/library.data')).status).toBe(200);
  });

  it('asks again on this computer when the connection fails', async () => {
    const { page, network, bridge } = setup();
    network.mockImplementationOnce(failedToFetch);
    network.mockResolvedValueOnce(fromApp());
    expect((await page.fetch(NOTE)).status).toBe(200);
    expect(bridge.requestFailed).toHaveBeenCalledTimes(1);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['page data', '/library.data?_routes=routes%2Flibrary'],
    ['the routes of the app', '/__manifest?paths=%2Flibrary&version=1'],
    ['an API answer', '/api/categories'],
    ['a resource', '/resources/sidebar?owner=1'],
  ])('covers %s, also as a finished Request', async (_name, path) => {
    const { page, network } = setup();
    network.mockImplementationOnce(failedToFetch);
    network.mockResolvedValueOnce(fromApp());
    const request = new Request(ORIGIN + path);
    expect((await page.fetch(request)).status).toBe(200);
  });

  it('sends the whole edit again when it is a finished Request', async () => {
    const { page, network } = setup();
    const bodies: string[] = [];
    network.mockImplementation(async (input) => {
      bodies.push(await (input as Request).text());
      if (bodies.length === 1) throw new TypeError('Failed to fetch');
      return fromApp();
    });
    await page.fetch(
      new Request(ORIGIN + NOTE, { method: 'POST', body: save() }),
    );
    expect(bodies).toEqual([save().toString(), save().toString()]);
  });

  it('treats an error page from something in between as a lost connection', async () => {
    const { page, network, bridge } = setup();
    network.mockResolvedValueOnce(badGateway());
    network.mockResolvedValueOnce(fromApp());
    expect((await page.fetch(NOTE)).status).toBe(200);
    expect(bridge.requestFailed).toHaveBeenCalledTimes(1);
  });

  it('leaves the errors of the web app itself to the page', async () => {
    const { page, network, bridge } = setup();
    network.mockResolvedValueOnce(fromApp(503));
    expect((await page.fetch(NOTE)).status).toBe(503);
    network.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    expect((await page.fetch('/api/usage')).status).toBe(503);
    expect(bridge.requestFailed).not.toHaveBeenCalled();
  });

  it('does not wait for ever for data or for a note to be saved', async () => {
    const { page, network } = setup();
    for (const init of [undefined, { method: 'POST', body: save() }]) {
      network.mockClear();
      network.mockImplementationOnce(() => new Promise(() => {}));
      network.mockResolvedValueOnce(fromApp());
      const answer = page.fetch(NOTE, init);
      await vi.waitFor(() => expect(network).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await answer).status).toBe(200);
    }
  });

  it('never repeats another change on its own while the first may still arrive', async () => {
    const { page, network } = setup();
    network.mockImplementationOnce(() => new Promise(() => {}));
    void page.fetch('/library.data', { method: 'POST', body: save('capture') });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('gives the page the first error when nothing can answer here', async () => {
    const { page, network } = setup({ local: false });
    network.mockImplementation(failedToFetch);
    await expect(page.fetch(NOTE)).rejects.toThrow('Failed to fetch');
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('does not mistake a page that is being left for a lost connection', async () => {
    const { page, network, bridge } = setup();
    const [name, leave] = page.addEventListener.mock.calls[0];
    expect(name).toBe('beforeunload');
    leave({ isTrusted: true });
    network.mockImplementationOnce(failedToFetch);
    network.mockResolvedValueOnce(fromApp());
    const answer = page.fetch(NOTE);
    await vi.advanceTimersByTimeAsync(500);
    expect(bridge.requestFailed).not.toHaveBeenCalled();
    // Still here: the user chose to stay, and the failure was a real one.
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await answer).status).toBe(200);
    expect(bridge.requestFailed).toHaveBeenCalledTimes(1);
  });

  it('is not misled when our own scripts ask whether all is saved', async () => {
    const { page, network, bridge } = setup();
    const [, leave] = page.addEventListener.mock.calls[0];
    leave({ isTrusted: false });
    network.mockImplementationOnce(failedToFetch);
    network.mockResolvedValueOnce(fromApp());
    await page.fetch(NOTE);
    expect(bridge.requestFailed).toHaveBeenCalledTimes(1);
  });

  describe('in doubt', () => {
    it('gives a slow page the time it needs while Notesploy answers', async () => {
      const { page, network, bridge } = setup({ local: false });
      let arrive = (_response: Response) => {};
      network.mockImplementationOnce(
        () => new Promise((resolve) => (arrive = resolve)),
      );
      const answer = page.fetch(NOTE);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(bridge.requestFailed.mock.calls).toEqual([[true]]);
      arrive(fromApp());
      expect((await answer).status).toBe(200);
      expect(network).toHaveBeenCalledTimes(1);
    });

    it('takes an answer that comes while Notesploy is being asked', async () => {
      const { page, network, bridge } = setup();
      let arrive = (_response: Response) => {};
      network.mockImplementationOnce(
        () => new Promise((resolve) => (arrive = resolve)),
      );
      bridge.requestFailed.mockReturnValueOnce(new Promise(() => {}));
      const answer = page.fetch(NOTE);
      await vi.advanceTimersByTimeAsync(10_000);
      arrive(fromApp());
      expect((await answer).status).toBe(200);
    });

    it('still goes offline when the slow request fails in the end', async () => {
      const { page, network, bridge } = setup({ local: false });
      let fail = (_error: Error) => {};
      network.mockImplementationOnce(
        () => new Promise((_resolve, reject) => (fail = reject)),
      );
      network.mockResolvedValueOnce(fromApp());
      const answer = page.fetch(NOTE);
      await vi.advanceTimersByTimeAsync(10_000);
      bridge.requestFailed.mockResolvedValueOnce(true);
      fail(new TypeError('Failed to fetch'));
      expect((await answer).status).toBe(200);
      expect(bridge.requestFailed.mock.calls).toEqual([[true], [false]]);
    });

    it('shows the page its own error when only that page is broken', async () => {
      const { page, network, bridge } = setup({ local: false });
      network.mockResolvedValueOnce(badGateway());
      expect((await page.fetch(NOTE)).status).toBe(502);
      expect(bridge.requestFailed.mock.calls).toEqual([[true]]);
    });
  });

  describe('while a note that is on this computer is slow to come', () => {
    const STORED = '["stored"]';
    /** The first request, which hangs until the test decides. */
    function slow(options: Parameters<typeof setup>[0]) {
      const app = setup(options);
      const first = {
        arrive: (_response: Response) => {},
        fail: (_error: Error) => {},
      };
      app.network.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            first.arrive = resolve;
            first.fail = reject;
          }),
      );
      return { ...app, first };
    }
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

    it('shows that one after three seconds, and reads it again later', async () => {
      const { page, bridge, first } = slow({ local: false, stored: STORED });
      const answer = page.fetch(`${NOTE}?_routes=x`);
      await pass(2_999);
      expect(bridge.storedNote).not.toHaveBeenCalled();
      await pass(1);
      const response = await answer;
      expect(await response.text()).toBe(STORED);
      // Without the mark, the router would take it for a broken connection.
      expect(response.headers.has('x-remix-response')).toBe(true);
      expect(bridge.storedNote).toHaveBeenCalledWith(`${NOTE}?_routes=x`);
      expect(bridge.refresh).not.toHaveBeenCalled();
      first.arrive(fromApp());
      await pass(0);
      expect(bridge.refresh).toHaveBeenCalledTimes(1);
    });

    it('does not wait until it is certain that the network is dead', async () => {
      const { page, network, bridge, first } = slow({ stored: STORED });
      let isLost = (_lost: boolean) => {};
      bridge.requestFailed.mockReturnValueOnce(
        new Promise((resolve) => (isLost = resolve)),
      );
      const answer = page.fetch(NOTE);
      await pass(3_000);
      expect(await (await answer).text()).toBe(STORED);
      // The shell is offline now, and reads the page again when that is over.
      isLost(true);
      first.fail(new TypeError('Failed to fetch'));
      await pass(60_000);
      expect(bridge.requestFailed).toHaveBeenCalledTimes(1);
      expect(bridge.refresh).not.toHaveBeenCalled();
      expect(network).toHaveBeenCalledTimes(1);
    });

    it('still reports a request that fails in the end', async () => {
      const { page, bridge, first } = slow({ local: false, stored: STORED });
      const answer = page.fetch(NOTE);
      await pass(3_000);
      await answer;
      first.fail(new TypeError('Failed to fetch'));
      await pass(0);
      expect(bridge.requestFailed.mock.calls).toEqual([[true], [false]]);
      expect(bridge.refresh).not.toHaveBeenCalled();
    });

    it('takes the answer of the server when that comes first', async () => {
      const { page, bridge, first } = slow({ local: false, stored: STORED });
      const answer = page.fetch(NOTE);
      await pass(2_500);
      first.arrive(fromApp());
      expect(await (await answer).text()).toBe('[]');
      await pass(60_000);
      expect(bridge.refresh).not.toHaveBeenCalled();
    });

    it('goes on waiting when it is not on this computer', async () => {
      const { page, bridge, first } = slow({ local: false });
      const answer = page.fetch(NOTE);
      await pass(60_000);
      expect(bridge.storedNote).toHaveBeenCalledTimes(1);
      first.arrive(fromApp());
      expect(await (await answer).text()).toBe('[]');
    });

    it('never puts an older version over a note that is shown', async () => {
      const { page, bridge, first } = slow({ local: false, stored: STORED });
      page.location.href = ORIGIN + NOTE.replace('.data', '');
      const answer = page.fetch(NOTE);
      await pass(60_000);
      expect(bridge.storedNote).not.toHaveBeenCalled();
      first.arrive(fromApp());
      expect(await (await answer).text()).toBe('[]');
    });

    it('asks only for notes', async () => {
      const { page, bridge } = slow({ local: false, stored: STORED });
      void page.fetch('/library.data');
      await pass(60_000);
      expect(bridge.storedNote).not.toHaveBeenCalled();
    });
  });

  describe('when a note is saved', () => {
    const edit = (text: string) => ({
      method: 'POST',
      body: new URLSearchParams({
        intent: 'note',
        noteId: 'n',
        expectedRevision: '4',
        text,
      }),
    });

    it('tells the shell what the server has now', async () => {
      const { page, network, bridge } = setup();
      network.mockResolvedValueOnce(fromApp());
      await page.fetch(NOTE, edit('Tea'));
      expect(bridge.noteSaved.mock.calls).toEqual([
        [{ pathname: NOTE, noteId: 'n', text: 'Tea', revision: 5 }],
      ]);
    });

    it('does not say so of one that is only kept on this computer', async () => {
      const { page, network, bridge } = setup();
      const kept = fromApp();
      kept.headers.set(KEPT_HEADER, '1');
      network.mockResolvedValueOnce(kept);
      await page.fetch(NOTE, edit('Tea'));
      expect(bridge.noteSaved).not.toHaveBeenCalled();
    });

    it('hands it over when the server refuses it for its revision', async () => {
      const { page, network, bridge } = setup();
      const kept = fromApp();
      kept.headers.set(KEPT_HEADER, '1');
      network.mockResolvedValueOnce(fromApp(409));
      network.mockResolvedValueOnce(kept);
      expect((await page.fetch(NOTE, edit('Tea'))).status).toBe(200);
      expect(bridge.saveRefused).toHaveBeenCalledTimes(1);
      expect(bridge.requestFailed).not.toHaveBeenCalled();
      expect(bridge.noteSaved).not.toHaveBeenCalled();
    });

    it('shows the refusal when the shell cannot take it', async () => {
      const { page, network } = setup({ local: false });
      network.mockResolvedValueOnce(fromApp(409));
      expect((await page.fetch(NOTE, edit('Tea'))).status).toBe(409);
      expect(network).toHaveBeenCalledTimes(1);
    });

    // A proxy or a firewall in between. The text must not depend on what it says.
    it.each([403, 413, 502])(
      'does not take a %d from something in between for an answer',
      async (status) => {
        const { page, network, bridge } = setup();
        for (const body of [edit('Tea').body, save('capture')]) {
          network.mockResolvedValueOnce(new Response('Blocked', { status }));
          network.mockResolvedValueOnce(fromApp());
          const answer = await page.fetch(NOTE, { method: 'POST', body });
          expect(answer.status).toBe(200);
        }
        expect(bridge.requestFailed.mock.calls).toEqual([[false], [false]]);
      },
    );
  });

  describe('while a note is open in the editor', () => {
    const edit = (text: string, expectedRevision: string) => ({
      method: 'POST',
      body: new URLSearchParams({
        intent: 'note',
        noteId: 'n',
        expectedRevision,
        text,
      }),
    });
    const kept = () => {
      const response = fromApp();
      response.headers.set(KEPT_HEADER, '1');
      return response;
    };
    /** The page has read the note in this version. */
    const reading = (text: string, revision: number) => {
      const app = setup();
      const thread = { notes: [{ id: 'n', text, revision }] };
      const loaderData = { root: null, 'routes/library.thread': { thread } };
      Object.assign(app.page, {
        __reactRouterDataRouter: { state: { loaderData } },
      });
      app.network.mockImplementation(async () => fromApp());
      return app;
    };

    it('asks whether the data it reads would mislead the editor', async () => {
      const { page, bridge, editor } = reading('Tea', 4);
      await page.fetch(NOTE);
      expect(bridge.keepOpenNotes).not.toHaveBeenCalled();
      editor.isOpen = true;
      bridge.keepOpenNotes.mockResolvedValueOnce('["held back"]');
      const response = await page.fetch(new Request(ORIGIN + NOTE));
      expect(await response.text()).toBe('["held back"]');
      expect(response.headers.has('x-remix-response')).toBe(true);
      expect(bridge.keepOpenNotes.mock.calls).toEqual([
        ['[]', [{ noteId: 'n', text: 'Tea', revision: 4, own: [] }]],
      ]);
      expect(await (await page.fetch(NOTE)).text()).toBe('[]');
      await page.fetch('/library.data');
      await page.fetch('/api/usage');
      expect(bridge.keepOpenNotes).toHaveBeenCalledTimes(2);
    });

    it('notices an editor that was opened while the data was on its way', async () => {
      const { page, network, bridge, editor } = reading('Tea', 4);
      network.mockImplementationOnce(async () => {
        editor.isOpen = true;
        return fromApp();
      });
      await page.fetch(NOTE);
      expect(bridge.keepOpenNotes).toHaveBeenCalledTimes(1);
    });

    it('knows what the page has saved since it read the note', async () => {
      const { page, network, bridge, editor } = reading('Tea', 4);
      editor.isOpen = true;
      const openNote = async () => {
        await page.fetch(NOTE);
        return bridge.keepOpenNotes.mock.lastCall![1][0];
      };
      const sha256 = (text: string) =>
        createHash('sha256').update(text).digest('hex');
      await page.fetch(NOTE, edit('Green tea', '4'));
      expect(await openNote()).toMatchObject({
        text: 'Green tea',
        revision: 5,
        own: [],
      });
      // Only kept on this computer: still on top of the same revision.
      network.mockImplementationOnce(async () => kept());
      await page.fetch(NOTE, edit('Green tea, hot', '5'));
      expect(await openNote()).toMatchObject({
        text: 'Green tea, hot',
        revision: 5,
        own: [sha256('Green tea, hot')],
      });
    });

    it('says which version each edit began with', async () => {
      const { page, network } = reading('Tea', 4);
      const from = () => headersOf(network.mock.lastCall!).get(FROM_HEADER);
      const sha256 = (text: string) =>
        createHash('sha256').update(text).digest('hex');
      network.mockImplementation(async () => kept());
      await page.fetch(NOTE, edit('Green tea', '4'));
      expect(from()).toBe(sha256('Tea'));
      await page.fetch(NOTE, edit('Green tea, hot', '4'));
      expect(from()).toBe(sha256('Green tea'));
      // The page reads the note again. Another window has changed it on this computer meanwhile.
      const { state } = (
        page as unknown as {
          __reactRouterDataRouter: { state: { loaderData: object } };
        }
      ).__reactRouterDataRouter;
      const notes = [{ id: 'n', text: 'Black tea', revision: 4 }];
      state.loaderData = { 'routes/library.thread': { thread: { notes } } };
      await page.fetch(NOTE, edit('Black tea, cold', '4'));
      expect(from()).toBe(sha256('Black tea'));
    });

    it('still says so when the last words are saved after the note was left', async () => {
      const { page, network, typeInNote } = reading('Tea', 4);
      network.mockImplementation(async () => kept());
      typeInNote();
      const { state } = (
        page as unknown as {
          __reactRouterDataRouter: { state: { loaderData: object } };
        }
      ).__reactRouterDataRouter;
      state.loaderData = { root: null };
      await page.fetch(NOTE, edit('Green tea', '4'));
      const from = headersOf(network.mock.lastCall!).get(FROM_HEADER);
      expect(from).toBe(createHash('sha256').update('Tea').digest('hex'));
    });

    it('counts the one that has just been closed, once', async () => {
      const { page, network, bridge } = reading('Tea', 4);
      network.mockImplementationOnce(async () => kept());
      await page.fetch(NOTE, edit('Green tea', '4'));
      await page.fetch(NOTE);
      await page.fetch(NOTE);
      expect(bridge.keepOpenNotes).toHaveBeenCalledTimes(1);
    });

    it('shows the page what it asked for when the shell does not answer', async () => {
      const { page, bridge, editor } = reading('Tea', 4);
      editor.isOpen = true;
      bridge.keepOpenNotes.mockRejectedValueOnce(new Error('Gone'));
      expect(await (await page.fetch(NOTE)).text()).toBe('[]');
    });
  });

  it('does not report a request that the page gave up', async () => {
    const { page, network, bridge } = setup();
    const stop = new AbortController();
    network.mockImplementationOnce(async () => {
      throw new DOMException('Aborted', 'AbortError');
    });
    stop.abort();
    await expect(page.fetch(NOTE, { signal: stop.signal })).rejects.toThrow(
      'Aborted',
    );
    expect(bridge.requestFailed).not.toHaveBeenCalled();
  });

  it.each([
    ['another site', 'https://example.com/x.data', undefined],
    ['a page or file', '/assets/app.js', undefined],
    ['an upload', '/library.data', { method: 'POST', body: new Blob(['x']) }],
    ['a change to the API', '/api/threads', { method: 'POST', body: '{}' }],
  ])('leaves %s alone', async (_name, url, init) => {
    const { page, network, bridge } = setup();
    network.mockImplementation(failedToFetch);
    await expect(page.fetch(url, init)).rejects.toThrow('Failed to fetch');
    expect(bridge.requestFailed).not.toHaveBeenCalled();
    expect(network).toHaveBeenCalledTimes(1);
  });

  describe('tells the shell what may have arrived already', () => {
    const triedOn = (call: Parameters<typeof fetch>) =>
      headersOf(call).get(TRIED_HEADER);
    const sha256 = (text: string) =>
      createHash('sha256').update(text).digest('hex');
    const edit = (text: string) => ({
      method: 'POST',
      body: new URLSearchParams({ intent: 'note', noteId: 'n', text }),
    });

    it('only on the second try of a request', async () => {
      const { page, network } = setup();
      network.mockImplementationOnce(failedToFetch);
      network.mockResolvedValueOnce(fromApp());
      const body = save('capture');
      await page.fetch('/library.data', { method: 'POST', body });
      expect(network.mock.calls.map(triedOn)).toEqual([null, '']);
    });

    it('with the last texts of a note, answered or not', async () => {
      const { page, network } = setup();
      const aborted = async () => {
        throw new DOMException('Aborted', 'AbortError');
      };
      network.mockImplementationOnce(aborted);
      await page.fetch(NOTE, edit('Grün')).catch(() => {});
      network.mockImplementationOnce(failedToFetch);
      network.mockResolvedValueOnce(fromApp());
      await page.fetch(new Request(ORIGIN + NOTE, edit('Grüner Tee')));
      const first = sha256('Grün');
      expect(network.mock.calls.map(triedOn)).toEqual([null, first, first]);

      // An answered one too: the page may not have the revision it led to.
      network.mockImplementation(async () => fromApp());
      for (const number of [1, 2, 3, 4, 5]) {
        await page.fetch(NOTE, edit(`Tee ${number}`));
      }
      await page.fetch(NOTE, edit('Tee 3'));
      expect(triedOn(network.mock.lastCall!)?.split(',')).toEqual(
        [1, 2, 4, 5].map((number) => sha256(`Tee ${number}`)),
      );
    });

    it('but not what belongs to an older revision', async () => {
      const { page, network } = setup();
      network.mockImplementation(async () => fromApp());
      const on = (text: string, revision: string) => {
        const { method, body } = edit(text);
        body.set('expectedRevision', revision);
        return { method, body };
      };
      await page.fetch(NOTE, on('Bread', '1'));
      await page.fetch(NOTE, on('Bread, milk', '3'));
      expect(triedOn(network.mock.lastCall!)).toBeNull();
      await page.fetch(NOTE, on('Bread, eggs', '3'));
      expect(triedOn(network.mock.lastCall!)).toBe(sha256('Bread, milk'));
    });
  });

  describe('signing out', () => {
    const signOut = () => ({
      method: 'POST',
      body: new URLSearchParams({ intent: 'signout' }),
    });

    it('goes on when nothing speaks against it', async () => {
      const { page, network, bridge } = setup();
      network.mockResolvedValue(fromApp(202));
      expect((await page.fetch('/library.data', signOut())).status).toBe(202);
      expect(bridge.signOut).toHaveBeenCalledOnce();
      // A shell that cannot answer keeps nobody signed in.
      bridge.signOut.mockRejectedValueOnce(new Error('gone'));
      expect((await page.fetch('/library.data', signOut())).status).toBe(202);
      expect(network).toHaveBeenCalledTimes(2);
    });

    it('never reaches the server when the user stays', async () => {
      const { page, network, bridge } = setup();
      bridge.signOut.mockResolvedValueOnce(encodeActionData({ ok: true }));
      const answer = await page.fetch(
        new Request(`${ORIGIN}/library.data`, signOut()),
      );
      expect(answer.status).toBe(200);
      expect(answer.headers.get('x-remix-response')).toBe('yes');
      expect(await answer.text()).toBe(encodeActionData({ ok: true }));
      expect(network).not.toHaveBeenCalled();
    });

    it('is the only thing that is asked about', async () => {
      const { page, network, bridge } = setup();
      network.mockImplementation(async () => fromApp());
      await page.fetch(NOTE, { method: 'POST', body: save() });
      await page.fetch(NOTE);
      expect(bridge.signOut).not.toHaveBeenCalled();
    });
  });

  it('passes notifications of the web app on', async () => {
    const { page, bridge } = setup();
    const registration = new page.ServiceWorkerRegistration();
    await registration.showNotification('Notesploy', { body: 'Ready.' });
    expect(bridge.notify).toHaveBeenCalledWith('Notesploy', 'Ready.');
    await registration.showNotification('Notesploy', {
      body: 'Ready.',
      data: { path: '/threads/1' },
    });
    expect(bridge.notify).toHaveBeenLastCalledWith(
      'Notesploy',
      'Ready.',
      '/threads/1',
    );
  });

  it('takes over notifications that say where they lead, and no others', () => {
    const { page, bridge, native } = setup();
    const options = { body: 'Ready.', data: { path: '/threads/1' } };
    const shown = new page.Notification('Tea', options);
    expect(shown).toBeInstanceOf(EventTarget);
    expect(bridge.notify.mock.calls).toEqual([['Tea', 'Ready.', '/threads/1']]);
    expect(native).not.toHaveBeenCalled();
    new page.Notification('Tea', { body: 'Ready.' });
    expect(native).toHaveBeenCalledWith('Tea', { body: 'Ready.' });
    expect(bridge.notify).toHaveBeenCalledTimes(1);
  });

  it('does not get around a permission that was not given', () => {
    const { page, bridge } = setup();
    expect(page.Notification.permission).toBe('granted');
    page.Notification.permission = 'denied';
    new page.Notification('Tea', { data: { path: '/threads/1' } });
    expect(bridge.notify).not.toHaveBeenCalled();
  });
});

describe('parseSavedNote', () => {
  const saved = { pathname: NOTE, noteId: 'n', text: '', revision: 2 };

  it('passes on what a page has saved', () => {
    expect(parseSavedNote({ ...saved, extra: 1 })).toEqual(saved);
  });

  it.each([
    null,
    'text',
    {},
    { ...saved, noteId: 1 },
    { ...saved, text: undefined },
    { ...saved, revision: NaN },
    { ...saved, pathname: null },
  ])('refuses %j', (value) => {
    expect(parseSavedNote(value)).toBeUndefined();
  });
});

describe('parseNotification', () => {
  it('accepts a title and a text, and shortens them', () => {
    const long = 'x'.repeat(1_000);
    const parsed = parseNotification({ title: long, body: long });
    expect(parsed?.title).toHaveLength(100);
    expect(parsed?.body).toHaveLength(300);
  });

  it('passes on a path inside Notesploy, and nothing else as one', () => {
    const parsed = (path: unknown) =>
      parseNotification({ title: 'Tea', body: '', path });
    expect(parsed('/threads/1?x=1#y')).toEqual({
      title: 'Tea',
      body: '',
      path: '/threads/1?x=1#y',
    });
    for (const path of [
      undefined,
      1,
      '',
      'threads/1',
      '//evil.example/x',
      '/\\evil.example/x',
      'https://evil.example',
      'javascript:alert(1)',
      `/${'x'.repeat(600)}`,
    ]) {
      expect(parsed(path)).toEqual({ title: 'Tea', body: '' });
    }
  });

  it.each([null, 'text', {}, { title: 1, body: '' }, { title: ' ', body: '' }])(
    'refuses %j',
    (value) => {
      expect(parseNotification(value)).toBeUndefined();
    },
  );
});
