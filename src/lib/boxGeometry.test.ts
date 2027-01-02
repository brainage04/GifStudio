import { describe, expect, it } from 'vitest';
import { keyboardBoxEdit, moveBoxInside, resizeBox } from './boxGeometry';

const limits = { minWidth: 10, minHeight: 10, maxWidth: 500, maxHeight: 500 };
const start = { x: 100, y: 100, width: 100, height: 50 };

describe('resizeBox', () => {
  it('keeps the opposite corner fixed when dragging the north-west handle', () => {
    expect(resizeBox(start, 'nw', -20, -10, { limits })).toEqual({ x: 80, y: 90, width: 120, height: 60 });
  });

  it('stops at the minimum size without moving the anchored edge', () => {
    expect(resizeBox(start, 'w', 200, 0, { limits })).toEqual({ x: 190, y: 100, width: 10, height: 50 });
  });

  it('keeps a contained box inside the space, measured from its anchor', () => {
    const space = { width: 250, height: 400 };
    expect(resizeBox(start, 'se', 300, 0, { limits, contain: space })).toEqual({
      x: 100,
      y: 100,
      width: 150,
      height: 50,
    });
    expect(resizeBox(start, 'n', 0, -300, { limits, contain: space })).toEqual({
      x: 100,
      y: 0,
      width: 100,
      height: 150,
    });
  });

  it('keeps the aspect ratio on corners, led by the edge that moved further, within the contained space', () => {
    const square = { x: 50, y: 50, width: 100, height: 100 };
    const space = { width: 300, height: 180 };
    // Width would reach 200, but only 130 fits below the anchor, so both stop at 130.
    expect(resizeBox(square, 'se', 100, 10, { limits, contain: space, aspect: 1 })).toEqual({
      x: 50,
      y: 50,
      width: 130,
      height: 130,
    });
  });

  it('ignores the aspect ratio on edge handles', () => {
    expect(resizeBox(start, 'e', 50, 0, { limits, aspect: 2 })).toEqual({ x: 100, y: 100, width: 150, height: 50 });
  });

  it('keeps an aspect-locked corner resize inside the contained space when min size conflicts with aspect', () => {
    const space = { width: 200, height: 160 };
    const boxLimits = { minWidth: 20, minHeight: 20, maxWidth: 180, maxHeight: 150 };
    const nearTop = { x: 0, y: 30, width: 120, height: 20 };
    const resized = resizeBox(nearTop, 'nw', -100, -100, { limits: boxLimits, contain: space, aspect: 0.25 });

    expect(resized.x).toBeGreaterThanOrEqual(0);
    expect(resized.y).toBeGreaterThanOrEqual(0);
    expect(resized.x + resized.width).toBeLessThanOrEqual(space.width);
    expect(resized.y + resized.height).toBeLessThanOrEqual(space.height);
    expect(resized.width).toBeGreaterThanOrEqual(boxLimits.minWidth);
    expect(resized.height).toBeGreaterThanOrEqual(boxLimits.minHeight);
    expect(resized.height).toBeLessThanOrEqual(50);
  });
});

describe('moveBoxInside', () => {
  it('stops at the space edges', () => {
    expect(moveBoxInside(start, -500, 500, { width: 300, height: 300 })).toEqual({
      x: 0,
      y: 250,
      width: 100,
      height: 50,
    });
  });
});

describe('keyboardBoxEdit', () => {
  const space = { width: 300, height: 200 };
  const move = (box: typeof start, dx: number, dy: number) => moveBoxInside(box, dx, dy, space);

  it('moves by one pixel with the arrow keys', () => {
    expect(keyboardBoxEdit(start, 'ArrowRight', false, move, { limits })).toEqual({ ...start, x: 101 });
    expect(keyboardBoxEdit(start, 'ArrowUp', false, move, { limits })).toEqual({ ...start, y: 99 });
  });

  it('resizes from the right and bottom edges with shift held', () => {
    expect(keyboardBoxEdit(start, 'ArrowRight', true, move, { limits })).toEqual({ ...start, width: 101 });
    expect(keyboardBoxEdit(start, 'ArrowLeft', true, move, { limits })).toEqual({ ...start, width: 99 });
    expect(keyboardBoxEdit(start, 'ArrowDown', true, move, { limits })).toEqual({ ...start, height: 51 });
    expect(keyboardBoxEdit(start, 'ArrowUp', true, move, { limits })).toEqual({ ...start, height: 49 });
  });

  it('keeps an aspect-locked box proportional for either arrow axis', () => {
    expect(keyboardBoxEdit(start, 'ArrowDown', true, move, { limits, aspect: start.width / start.height })).toEqual({
      ...start,
      width: 102,
      height: 51,
    });
    expect(keyboardBoxEdit(start, 'ArrowUp', true, move, { limits, aspect: start.width / start.height })).toEqual({
      ...start,
      width: 98,
      height: 49,
    });
  });

  it('stops resizing at the limits and ignores unrelated keys', () => {
    const atMinimum = { ...start, width: 10, height: 10 };
    expect(keyboardBoxEdit(atMinimum, 'ArrowLeft', true, move, { limits })).toEqual(atMinimum);
    expect(keyboardBoxEdit(atMinimum, 'ArrowUp', true, move, { limits })).toEqual(atMinimum);
    expect(keyboardBoxEdit(start, 'Enter', false, move, { limits })).toBeNull();
  });

  it('stops an edge resize at the contained space boundary', () => {
    const box = { x: 0, y: 0, width: 100, height: 100 };
    const resized = keyboardBoxEdit(box, 'ArrowRight', true, (b, dx, dy) => moveBoxInside(b, dx, dy, space), {
      limits,
      contain: { width: 100, height: 100 },
    });

    expect(resized).toEqual(box);
  });
});
