// Zoom of the track drawing: fixed steps, or "fit" to the width. Remembered per browser.

export type Zoom = number | 'fit';
export const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2] as const;
export const BASE_CELL_PX = 48;

const KEY = 'seinhuis-tms.zoom';

// Fit can lie past the steps; there is then no step further that way, so the scale stays.
export function zoomIn(z: Zoom, fitScale: number): number {
  const scale = z === 'fit' ? fitScale : z;
  return ZOOM_STEPS.find((step) => step > scale) ?? Math.max(scale, ZOOM_STEPS[ZOOM_STEPS.length - 1]!);
}

export function zoomOut(z: Zoom, fitScale: number): number {
  const scale = z === 'fit' ? fitScale : z;
  return ZOOM_STEPS.findLast((step) => step < scale) ?? Math.min(scale, ZOOM_STEPS[0]);
}

export function fitScale(columns: number, availablePx: number): number {
  return availablePx / (columns * BASE_CELL_PX);
}

/** Below this there is no room for a drawing that stays and a page that scrolls under it. */
const MIN_ROOM_PX = 320;

/**
 * The most height the drawing may take while it stays on the screen, or null when it has to scroll
 * with the page. Half the window, but a large header leaves the page at least 40 % of the rest.
 */
export function pinnedHeight(windowPx: number, headerPx: number): number | null {
  const room = windowPx - headerPx;
  return room < MIN_ROOM_PX ? null : Math.floor(Math.min(windowPx / 2, room * 0.6));
}

// A browser that blocks storage throws, already when `localStorage` is read.
export function loadZoom(storage?: Storage): Zoom {
  try {
    const stored = (storage ?? localStorage).getItem(KEY);
    if (stored === 'fit') return 'fit';
    return ZOOM_STEPS.find((step) => String(step) === stored) ?? 1;
  } catch {
    return 1;
  }
}

export function saveZoom(z: Zoom, storage?: Storage): void {
  try {
    (storage ?? localStorage).setItem(KEY, String(z));
  } catch {
    // The zoom is then only not remembered.
  }
}
