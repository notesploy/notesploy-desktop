import type { Rect } from './window-state';

// Where the quick capture window opens: on the screen the person is using, in the upper part of
// it, and only as large as what it shows. A size set by hand is kept, a position is not.

export interface Size {
  width: number;
  height: number;
}

export const CAPTURE_MIN: Size = { width: 380, height: 240 };

const SHORT: Size = { width: 520, height: 320 };
const LONG: Size = { width: 520, height: 560 };
/** A page of the web app, such as the sign-in page. */
const PAGE: Size = { width: 560, height: 720 };
const FROM_TOP = 0.2;

export type CaptureContentKind = 'short' | 'long' | 'page';

/** Whether a text needs the taller window to be read. */
export function contentKind(text: string): CaptureContentKind {
  return text.length > 280 || text.split('\n', 6).length > 5 ? 'long' : 'short';
}

const clamp = (value: number, least: number, most: number) =>
  Math.round(Math.max(least, Math.min(value, most)));

export interface CaptureBoundsOptions {
  /** The part of the screen that is free for windows. */
  workArea: Rect;
  kind: CaptureContentKind;
  /** The size the person has given the form, if they have. */
  chosen?: Size;
  /** The zoom of the form, 1 for 100%. */
  zoom: number;
}

export function captureBounds({
  workArea,
  kind,
  chosen,
  zoom,
}: CaptureBoundsOptions): Rect {
  const usual = { short: SHORT, long: LONG, page: PAGE }[kind];
  const size =
    kind !== 'page' && chosen
      ? chosen
      : { width: usual.width * zoom, height: usual.height * zoom };
  const width = clamp(size.width, CAPTURE_MIN.width, workArea.width);
  const height = clamp(size.height, CAPTURE_MIN.height, workArea.height);
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y:
      workArea.y +
      clamp(workArea.height * FROM_TOP, 0, workArea.height - height),
    width,
    height,
  };
}

/** Whether the middle of a window lies on this screen. */
export function isOn(workArea: Rect, bounds: Rect): boolean {
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  return (
    x >= workArea.x &&
    x < workArea.x + workArea.width &&
    y >= workArea.y &&
    y < workArea.y + workArea.height
  );
}

/** Moving to a screen with another scale can change a size by a pixel or two. */
export function isResized(from: Size, to: Size): boolean {
  return (
    Math.abs(from.width - to.width) > 4 || Math.abs(from.height - to.height) > 4
  );
}

/** Reads a stored size. Undefined for anything else. */
export function parseSize(raw: string | undefined): Size | undefined {
  let data: unknown;
  try {
    data = JSON.parse(raw ?? '');
  } catch {
    return undefined;
  }
  const { width, height } = (data ?? {}) as Partial<Record<string, unknown>>;
  const isSize = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0;
  return isSize(width) && isSize(height)
    ? { width: Math.round(width), height: Math.round(height) }
    : undefined;
}
