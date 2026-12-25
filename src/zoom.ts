// Zoom levels as Electron counts them: 0 is 100%, and each whole level is 20% more or less.
const ZOOM_STEP = 0.5;
export const MIN_ZOOM_LEVEL = -4; // 48%
export const MAX_ZOOM_LEVEL = 6; // 299%

// The level after one step, the same step as the View menu's zoom items. A page already past a
// limit (the menu has none) stays where it is rather than jump back the wrong way.
export function nextZoomLevel(
  current: number,
  direction: 'in' | 'out',
): number {
  return direction === 'in'
    ? Math.max(current, Math.min(MAX_ZOOM_LEVEL, current + ZOOM_STEP))
    : Math.min(current, Math.max(MIN_ZOOM_LEVEL, current - ZOOM_STEP));
}
