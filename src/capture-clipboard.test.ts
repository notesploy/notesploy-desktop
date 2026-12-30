import { describe, expect, it } from 'vitest';
import {
  NOT_TEXT_NOTICE,
  readClipboard,
  UNREADABLE_NOTICE,
} from './capture-clipboard';
import { HIGHLIGHT_MAX } from './capture-input';

const clipboard = (text: string, types: string[] = []) => ({
  readText: async () => text,
  read: async () => (types.length > 0 ? [{ types }] : []),
});

describe('readClipboard', () => {
  it('takes the text as a text field would show it', async () => {
    expect(await readClipboard(clipboard(' One\r\nTwo\rThree \n'))).toEqual({
      text: 'One\nTwo\nThree',
    });
  });

  it('starts empty when there is nothing', async () => {
    expect(await readClipboard(clipboard(' \n'))).toEqual({ text: '' });
    expect(await readClipboard(clipboard('', ['text/html']))).toEqual({
      text: '',
    });
  });

  it.each(['image/png', 'text/uri-list'])(
    'says so when %s was copied',
    async (type) => {
      expect(await readClipboard(clipboard('', [type]))).toEqual({
        text: '',
        notice: NOT_TEXT_NOTICE,
      });
    },
  );

  it('prefers the text of something that is also a picture', async () => {
    const copied = clipboard('A cell', ['image/png', 'text/plain']);
    expect(await readClipboard(copied)).toEqual({ text: 'A cell' });
  });

  it('never keeps the form from opening', async () => {
    const broken = async () => {
      throw new Error('Access is denied.');
    };
    expect(await readClipboard({ readText: broken, read: broken })).toEqual({
      text: '',
      notice: UNREADABLE_NOTICE,
    });
    expect(
      await readClipboard({ readText: async () => '', read: broken }),
    ).toEqual({ text: '' });
  });

  it('says at once when a text is too long for one save', async () => {
    const longest = 'x'.repeat(HIGHLIGHT_MAX);
    expect(await readClipboard(clipboard(longest))).toEqual({ text: longest });
    // The count is that of the whole text, also when not all of it is shown.
    const { text, notice } = await readClipboard(
      clipboard('🙂'.repeat(1_000_001)),
    );
    expect(notice).toContain('2,000,002 characters');
    expect(text.length).toBe(100_000);
    expect(text.isWellFormed()).toBe(true);
  });
});
