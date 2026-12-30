// The size of the app window the first time it opens, before there is a saved size to restore.
//
// It used to be the whole work area, which on a very wide screen (5120x1440, say) made a window
// several times wider than the page is designed for. Now it is a comfortable size, or the work
// area if that is smaller.
export const DEFAULT_WINDOW_WIDTH = 1440;
export const DEFAULT_WINDOW_HEIGHT = 900;

export type Size = { width: number; height: number };

export function defaultWindowSize(workArea: Size): Size {
  return {
    width: Math.min(workArea.width, DEFAULT_WINDOW_WIDTH),
    height: Math.min(workArea.height, DEFAULT_WINDOW_HEIGHT),
  };
}
