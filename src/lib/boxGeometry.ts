export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const resizeDirections = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
export type ResizeDirection = (typeof resizeDirections)[number];

export interface SizeLimits {
  minWidth: number;
  minHeight: number;
  maxWidth: number;
  maxHeight: number;
}

export interface ResizeOptions {
  limits: SizeLimits;
  contain?: { width: number; height: number };
  aspect?: number | null;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export const resizeBox = (
  start: Box,
  direction: ResizeDirection,
  dx: number,
  dy: number,
  { limits, contain, aspect }: ResizeOptions,
): Box => {
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  let { maxWidth, maxHeight } = limits;
  if (contain) {
    if (direction.includes('e')) maxWidth = Math.min(maxWidth, contain.width - start.x);
    if (direction.includes('w')) maxWidth = Math.min(maxWidth, right);
    if (direction.includes('s')) maxHeight = Math.min(maxHeight, contain.height - start.y);
    if (direction.includes('n')) maxHeight = Math.min(maxHeight, bottom);
  }

  let width = start.width;
  let height = start.height;
  if (direction.includes('e')) width = start.width + dx;
  if (direction.includes('w')) width = start.width - dx;
  if (direction.includes('s')) height = start.height + dy;
  if (direction.includes('n')) height = start.height - dy;
  width = clamp(width, limits.minWidth, maxWidth);
  height = clamp(height, limits.minHeight, maxHeight);

  if (aspect && direction.length === 2) {
    if (Math.abs(width - start.width) >= Math.abs(height - start.height)) {
      height = width / aspect;
    } else {
      width = height * aspect;
    }
    const shrink = Math.min(1, maxWidth / width, maxHeight / height);
    width *= shrink;
    height *= shrink;
    const grow = Math.max(1, limits.minWidth / width, limits.minHeight / height);
    width *= grow;
    height *= grow;
    width = clamp(width, limits.minWidth, maxWidth);
    height = clamp(height, limits.minHeight, maxHeight);
  }

  return {
    x: direction.includes('w') ? right - width : start.x,
    y: direction.includes('n') ? bottom - height : start.y,
    width,
    height,
  };
};

export const moveBoxInside = (box: Box, dx: number, dy: number, space: { width: number; height: number }): Box => ({
  ...box,
  x: clamp(box.x + dx, 0, Math.max(0, space.width - box.width)),
  y: clamp(box.y + dy, 0, Math.max(0, space.height - box.height)),
});

export const keyboardBoxEdit = (
  start: Box,
  key: string,
  shiftKey: boolean,
  move: (start: Box, dx: number, dy: number) => Box,
  resizeOptions: ResizeOptions,
): Box | null => {
  const dx = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
  const dy = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
  if (!dx && !dy) {
    return null;
  }
  if (!shiftKey) {
    return move(start, dx, dy);
  }
  return resizeBox(start, 'se', dx, dy, resizeOptions);
};
