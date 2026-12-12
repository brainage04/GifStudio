export const MIN_OVERLAY_DIMENSION = 16;
export const MAX_OVERLAY_SCALE = 4;

export const maxOverlayDimension = (natural: number) =>
  natural > 0 ? Math.max(natural * MAX_OVERLAY_SCALE, MIN_OVERLAY_DIMENSION) : Infinity;

export const clampOverlayDimension = (value: number, natural: number) =>
  Math.min(Math.max(value || 1, 1), maxOverlayDimension(natural));
