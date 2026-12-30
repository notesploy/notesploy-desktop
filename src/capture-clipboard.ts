import { HIGHLIGHT_MAX, tooLongMessage } from './capture-input';

// What is on the clipboard when quick capture opens. It is read in the main process, shown in the
// form, and stays on this computer until the person saves it.

export interface ClipboardLike {
  readText(): Promise<string>;
  read(): Promise<{ readonly types: readonly string[] }[]>;
}

/** What the form opens with, and a line about it where one is needed. */
export interface CaptureStart {
  text: string;
  notice?: string;
}

// More than fits in one save, so that the rest can be cut by hand, and still quick to show.
const SHOWN_LIMIT = 100_000;
const NOT_TEXT = /^image\/|^text\/uri-list$|file/i;

export const NOT_TEXT_NOTICE =
  'Images and files can’t be saved here yet. Add them in Notesploy.';
export const UNREADABLE_NOTICE =
  'What you copied could not be read. Paste it here instead.';

/** Never rejects: the form opens whatever is on the clipboard. */
export async function readClipboard(
  clipboard: ClipboardLike,
): Promise<CaptureStart> {
  let text: string;
  try {
    text = await clipboard.readText();
  } catch {
    return { text: '', notice: UNREADABLE_NOTICE };
  }
  // Line ends as a text field keeps them, so that the two can be compared.
  text = text.replace(/\r\n?/g, '\n').trim();
  if (text.length > HIGHLIGHT_MAX) {
    return {
      text: text.slice(0, SHOWN_LIMIT).toWellFormed(),
      notice: tooLongMessage(text.length),
    };
  }
  if (text !== '') return { text: text.toWellFormed() };
  const items = await clipboard.read().catch(() => []);
  const hasOther = items.some(({ types }) =>
    types.some((type) => NOT_TEXT.test(type)),
  );
  return hasOther ? { text: '', notice: NOT_TEXT_NOTICE } : { text: '' };
}
