import { describe, expect, it, vi } from 'vitest';
import {
  composeFrame,
  createSpriteCache,
  type Captions,
  type Picture,
  type SpriteCache,
  type TemplatePixels,
  type WhoIsThisKidTemplate,
} from './whoIsThisKid';

const template = {
  width: 50,
  height: 50,
  fps: 22,
  source: 'source.gif',
  patches: { file: 'patches.png', size: [0, 0] },
  glyphs: 'glyphs.json',
  label: { referenceLeft: 0, referenceRight: 1, referenceBaseline: 0 },
  editor: { frame: 0 },
  frames: [{ face: [25, 25, 10] }],
} as unknown as WhoIsThisKidTemplate;

const pixels: TemplatePixels = {
  frames: new Uint8Array(50 * 50 * 3).fill(10),
  patches: new Uint8Array(0),
};

const captions: Captions = { problem: null, draw: () => {} };
const placement = { scale: 1, offsetX: 0, offsetY: 0 };

/** A 2×20000 picture shaded by row band, so a vertical slice is recognisable. */
const tallPicture = (): Picture => {
  const rgb = new Uint8Array(2 * 20_000 * 3);
  for (let row = 0; row < 20_000; row += 1) {
    for (let x = 0; x < 2; x += 1) {
      const at = (row * 2 + x) * 3;
      const shade = Math.floor(row / 80);
      rgb[at] = shade;
      rgb[at + 1] = shade;
      rgb[at + 2] = shade;
    }
  }
  return { width: 2, height: 20_000, rgb, mask: new Float32Array(2 * 20_000).fill(1) };
};

describe('pastePicture sprite sizing', () => {
  it('never asks the sprite cache for a sprite taller than the frame', () => {
    // The 2×20000 picture at face size 10 would need a 10×100000 sprite, of which only
    // 50 rows can ever be visible in the 50px frame.
    const requested: [number, number][] = [];
    const spriteCache: SpriteCache = {
      get: (_picture, spriteWidth, spriteHeight) => {
        requested.push([spriteWidth, spriteHeight]);
        return { sprite: new Uint8Array(3), mask: new Float32Array(1).fill(1) };
      },
    };

    composeFrame(template, pixels, 0, tallPicture(), { placement, captions, spriteCache });

    for (const [width, height] of requested) {
      expect(width).toBeLessThanOrEqual(50);
      expect(height).toBeLessThanOrEqual(50);
    }
  });

  it('still pastes the visible slice of a tall picture at the right place', () => {
    const frame = composeFrame(template, pixels, 0, tallPicture(), { placement, captions });

    // Visible sprite rows map to source rows ~9995..10005 (shade ~125); the frame must
    // show that slice, not the top (shade 0) or bottom (shade 249) of the picture.
    const centre = (25 * 50 + 25) * 3;
    const top = (0 * 50 + 25) * 3;
    expect(frame[centre]).toBeGreaterThanOrEqual(119);
    expect(frame[centre]).toBeLessThanOrEqual(131);
    expect(frame[top]).toBeGreaterThanOrEqual(118);
    expect(frame[top]).toBeLessThanOrEqual(130);
  });

  it('uses the cache at full sprite size when the sprite is fully on frame', () => {
    const picture: Picture = {
      width: 2,
      height: 2,
      rgb: new Uint8Array(2 * 2 * 3).fill(200),
      mask: new Float32Array(4).fill(1),
    };
    const cache = createSpriteCache();
    const get = vi.fn(cache.get);
    const frame = composeFrame(template, pixels, 0, picture, {
      placement,
      captions,
      spriteCache: { get },
    });

    expect(get).toHaveBeenCalledWith(picture, 10, 10);
    expect(frame[(25 * 50 + 25) * 3]).toBe(200);
  });
});
