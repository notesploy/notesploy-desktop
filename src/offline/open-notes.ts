import { findNote, replaceNote } from './router-data';

// An open editor keeps its own text whatever the page reads, but it takes over the revision that
// comes with it. With the revision of a version it does not show, its next save would replace that
// version unseen. So the page is handed the version its editor shows, with the revision of that.
// The server then refuses the next save, and the outbox asks the user which text to keep.

/** A note that is open in the editor, as the page knows it. */
export interface OpenNote {
  noteId: string;
  text: string;
  revision: number;
  /** Hashes of the texts the page has sent on top of that revision. */
  own: readonly string[];
}

/** The page data to use instead, or undefined when it can be used as it is. */
export function keepOpenNotes(
  page: string,
  notes: readonly OpenNote[],
  hash: (text: string) => string,
): string | undefined {
  let kept: string | undefined;
  for (const note of notes) {
    const read = findNote(kept ?? page, note.noteId);
    // The same revision can come with another text: one that another window has saved on this
    // computer, and that the server does not have yet.
    if (!read || read.revision < note.revision) continue;
    // The user's own words, saved after all or by the outbox.
    if (read.text === note.text || note.own.includes(hash(read.text))) continue;
    kept = replaceNote(kept ?? page, note.noteId, note) ?? kept;
  }
  return kept;
}

/** Checks what the page says about its open notes. */
export function parseOpenNotes(value: unknown): OpenNote[] {
  if (!Array.isArray(value)) return [];
  return value.filter((note): note is OpenNote => {
    if (typeof note !== 'object' || note === null) return false;
    const { noteId, text, revision, own } = note as Record<string, unknown>;
    return (
      typeof noteId === 'string' &&
      typeof text === 'string' &&
      Number.isInteger(revision) &&
      Array.isArray(own) &&
      own.every((one) => typeof one === 'string')
    );
  });
}
