import path from 'node:path';
import type { Session } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  attachDownloadHandler,
  isAllowedDownload,
  type DownloadHandlerOptions,
} from './downloads';

const ORIGIN = 'https://app.notesploy.test';
const DOWNLOADS = path.join('C:', 'Users', 'me', 'Downloads');
const PAGE = `${ORIGIN}/library`;

type DoneState = 'completed' | 'cancelled' | 'interrupted';

function setup(overrides: Partial<DownloadHandlerOptions> = {}) {
  let willDownload:
    | ((event: unknown, item: unknown, webContents: unknown) => void)
    | undefined;
  const session = {
    on: vi.fn((name: string, listener: typeof willDownload) => {
      if (name === 'will-download') willDownload = listener;
    }),
  };
  const options: DownloadHandlerOptions = {
    session: session as unknown as Pick<Session, 'on'>,
    appOrigin: ORIGIN,
    downloadsPath: DOWNLOADS,
    showNotification: vi.fn(),
    showItemInFolder: vi.fn(),
    ...overrides,
  };
  attachDownloadHandler(options);
  return {
    options,
    session,
    fire(url: string, filename: string, pageUrl: string | null = PAGE) {
      let doneListener:
        | ((event: unknown, state: DoneState) => void)
        | undefined;
      const item = {
        getURL: () => url,
        getFilename: () => filename,
        getSavePath: vi.fn(() => path.join(DOWNLOADS, 'saved-name.pdf')),
        setSaveDialogOptions: vi.fn(),
        cancel: vi.fn(),
        once: vi.fn((name: string, listener: typeof doneListener) => {
          if (name === 'done') doneListener = listener;
        }),
      };
      const event = { preventDefault: vi.fn() };
      const webContents = pageUrl === null ? null : { getURL: () => pageUrl };
      willDownload?.(event, item, webContents);
      return {
        item,
        event,
        finish(state: DoneState) {
          doneListener?.({}, state);
        },
      };
    },
  };
}

describe('isAllowedDownload', () => {
  it.each([
    [`${ORIGIN}/export/library.zip`, PAGE],
    [`blob:${ORIGIN}/3f2a-blob`, PAGE],
    ['data:text/plain;base64,aGk=', PAGE],
    [`${ORIGIN}/export/library.zip`, null],
  ])('accepts %s from page %s', (itemUrl, pageUrl) => {
    expect(isAllowedDownload(itemUrl, pageUrl, ORIGIN)).toBe(true);
  });

  it.each([
    ['https://cdn.example.com/file.pdf', PAGE],
    [`${ORIGIN}/export.zip`, 'https://evil.test/page'],
    ['https://cdn.example.com/file.pdf', null],
    [`blob:${ORIGIN}/3f2a-blob`, null],
    ['data:text/plain;base64,aGk=', null],
    ['file:///C:/Users/me/secret.txt', PAGE],
    ['javascript:alert(1)', PAGE],
    [`blob:https://evil.test/x`, PAGE],
    ['not a url', PAGE],
  ])('refuses %s from page %s', (itemUrl, pageUrl) => {
    expect(isAllowedDownload(itemUrl, pageUrl, ORIGIN)).toBe(false);
  });
});

describe('attachDownloadHandler', () => {
  it('registers a will-download listener on the session', () => {
    const { session } = setup();
    expect(session.on).toHaveBeenCalledWith(
      'will-download',
      expect.any(Function),
    );
  });

  it('opens Save As at the Downloads folder with the suggested name', () => {
    const { fire } = setup();
    const { item, event } = fire(`${ORIGIN}/export/x.pdf`, 'x.pdf');
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(item.cancel).not.toHaveBeenCalled();
    expect(item.setSaveDialogOptions).toHaveBeenCalledWith({
      defaultPath: path.join(DOWNLOADS, 'x.pdf'),
    });
  });

  it('strips directories from the suggested filename', () => {
    const { fire } = setup();
    const { item } = fire(`${ORIGIN}/export`, '../../Startup/evil.bat');
    expect(item.setSaveDialogOptions).toHaveBeenCalledWith({
      defaultPath: path.join(DOWNLOADS, 'evil.bat'),
    });
  });

  it('notifies on completion and shows the file when clicked', () => {
    const { options, fire } = setup();
    const { finish } = fire(`${ORIGIN}/export/x.pdf`, 'x.pdf');
    finish('completed');
    expect(options.showNotification).toHaveBeenCalledTimes(1);
    const notification = vi.mocked(options.showNotification).mock.calls[0][0];
    expect(notification.title).toBe('Download complete');
    expect(notification.body).toBe('saved-name.pdf');
    expect(options.showItemInFolder).not.toHaveBeenCalled();
    notification.onClick?.();
    expect(options.showItemInFolder).toHaveBeenCalledWith(
      path.join(DOWNLOADS, 'saved-name.pdf'),
    );
  });

  it('says what to do when the transfer is interrupted', () => {
    const { options, fire } = setup();
    const { finish } = fire(`${ORIGIN}/export/x.pdf`, 'x.pdf');
    finish('interrupted');
    expect(options.showNotification).toHaveBeenCalledWith({
      title: 'Download didn’t finish',
      body: 'x.pdf. Check your connection, then download it again.',
    });
  });

  it('stays quiet when the user cancels', () => {
    const { options, fire } = setup();
    const { finish } = fire(`${ORIGIN}/export/x.pdf`, 'x.pdf');
    finish('cancelled');
    expect(options.showNotification).not.toHaveBeenCalled();
  });

  it('never uses the word failed in notifications', () => {
    const { options, fire } = setup();
    fire(`${ORIGIN}/export/x.pdf`, 'x.pdf').finish('interrupted');
    const text = JSON.stringify(vi.mocked(options.showNotification).mock.calls);
    expect(text.toLowerCase()).not.toContain('fail');
  });

  it('cancels a download from a foreign origin without prompting', () => {
    const { options, fire } = setup();
    const { item, event, finish } = fire(
      'https://cdn.example.com/file.pdf',
      'file.pdf',
    );
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(item.cancel).toHaveBeenCalledTimes(1);
    expect(item.setSaveDialogOptions).not.toHaveBeenCalled();
    finish('completed');
    expect(options.showNotification).not.toHaveBeenCalled();
  });

  it('cancels a blob download when the page is not the app origin', () => {
    const { fire } = setup();
    const { item, event } = fire(
      `blob:${ORIGIN}/abc`,
      'a.txt',
      'https://evil.test/',
    );
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(item.cancel).toHaveBeenCalledTimes(1);
  });

  it('accepts a blob download created by the app page', () => {
    const { fire } = setup();
    const { item, event } = fire(`blob:${ORIGIN}/abc`, 'a.txt');
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(item.setSaveDialogOptions).toHaveBeenCalled();
  });
});
