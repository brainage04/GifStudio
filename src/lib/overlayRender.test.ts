import { describe, expect, it } from 'vitest';
import { normalizeOverlayPlacement, overlayRenderPlan, roundOverlayCrop } from './overlayRender';

const base = { width: 400, height: 218 };
const natural = { width: 400, height: 400 };
const fullCrop = { x: 0, y: 0, width: 400, height: 400 };
const placement = { x: 58, y: 0, width: 120, height: 120 };

describe('roundOverlayCrop', () => {
  it('rounds a crop inward so it cannot extend past the overlay edge', () => {
    expect(roundOverlayCrop({ x: 0.5, y: 0.5, width: 399.5, height: 399.5 }, natural)).toEqual({
      x: 1,
      y: 1,
      width: 399,
      height: 399,
    });
  });

  it('clamps an out-of-range crop into the overlay', () => {
    expect(roundOverlayCrop({ x: -10, y: 390, width: 500, height: 500 }, natural)).toEqual({
      x: 0,
      y: 390,
      width: 400,
      height: 10,
    });
  });
});

describe('normalizeOverlayPlacement', () => {
  it('keeps at least a sliver of the overlay visible and caps its scale at four times the crop', () => {
    expect(
      normalizeOverlayPlacement({ x: 1000, y: -1000, width: 5000, height: 5000 }, base, { width: 200, height: 100 }),
    ).toEqual({ x: 380, y: -380, width: 800, height: 400 });
  });
});

describe('overlayRenderPlan', () => {
  it('does not plan a render before the overlay image and crop are ready', () => {
    expect(
      overlayRenderPlan({ base, overlayNatural: { width: 0, height: 0 }, overlayCrop: fullCrop, placement }),
    ).toBeNull();
    expect(
      overlayRenderPlan({
        base,
        overlayNatural: natural,
        overlayCrop: { x: 0, y: 0, width: 0, height: 0 },
        placement,
      }),
    ).toBeNull();
  });

  it('omits the crop filter when the whole overlay is used', () => {
    const plan = overlayRenderPlan({ base, overlayNatural: natural, overlayCrop: fullCrop, placement });

    expect(plan?.filterGraph).toBe(
      '[1:v]scale=120:120[overlay];[0:v][overlay]overlay=58:0,split[gif][palette_src];[palette_src]palettegen[palette];[gif][palette]paletteuse',
    );
  });

  it('rounds and clamps the crop filter to the overlay bounds', () => {
    const plan = overlayRenderPlan({
      base,
      overlayNatural: natural,
      overlayCrop: { x: 0.5, y: 0.5, width: 399.5, height: 399.5 },
      placement,
    });

    expect(plan?.filterGraph).toContain('[1:v]crop=399:399:1:1,scale=120:120[overlay]');
  });

  it('uses the rounded scale and placement in the filter graph', () => {
    const plan = overlayRenderPlan({
      base,
      overlayNatural: natural,
      overlayCrop: fullCrop,
      placement: { x: 12.4, y: 8.6, width: 120.5, height: 60.4 },
    });

    expect(plan?.placement).toEqual({ x: 12, y: 9, width: 121, height: 60 });
    expect(plan?.filterGraph).toContain('scale=121:60[overlay];[0:v][overlay]overlay=12:9,');
  });
});
