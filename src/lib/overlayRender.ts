import type { Box } from './boxGeometry';
import { clampOverlayDimension } from './placement';

export interface Size {
  width: number;
  height: number;
}

export interface OverlayRenderInput {
  base: Size;
  overlayNatural: Size;
  overlayCrop: Box;
  placement: Box;
}

export interface OverlayRenderPlan {
  placement: Box;
  filterGraph: string;
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export const normalizeOverlayPlacement = (placement: Box, base: Size, crop: Size): Box => {
  const safeWidth = clampOverlayDimension(placement.width, crop.width);
  const safeHeight = clampOverlayDimension(placement.height, crop.height);
  const minVisibleX = Math.min(safeWidth, Math.max(20, base.width * 0.05));
  const minVisibleY = Math.min(safeHeight, Math.max(20, base.height * 0.05));

  return {
    x: clamp(placement.x || 0, minVisibleX - safeWidth, base.width - minVisibleX),
    y: clamp(placement.y || 0, minVisibleY - safeHeight, base.height - minVisibleY),
    width: safeWidth,
    height: safeHeight,
  };
};

export const roundOverlayCrop = (crop: Box, natural: Size): Box => {
  const naturalWidth = Math.max(1, Math.round(natural.width));
  const naturalHeight = Math.max(1, Math.round(natural.height));
  const x = clamp(Math.round(crop.x), 0, naturalWidth - 1);
  const y = clamp(Math.round(crop.y), 0, naturalHeight - 1);

  return {
    x,
    y,
    width: clamp(Math.round(crop.width), 1, naturalWidth - x),
    height: clamp(Math.round(crop.height), 1, naturalHeight - y),
  };
};

export const overlayRenderPlan = ({
  base,
  overlayNatural,
  overlayCrop,
  placement,
}: OverlayRenderInput): OverlayRenderPlan | null => {
  if (!(overlayNatural.width > 0 && overlayNatural.height > 0) || !(overlayCrop.width > 0 && overlayCrop.height > 0)) {
    return null;
  }

  const natural = {
    width: Math.max(1, Math.round(overlayNatural.width)),
    height: Math.max(1, Math.round(overlayNatural.height)),
  };
  const crop = roundOverlayCrop(overlayCrop, natural);
  const normalized = normalizeOverlayPlacement(placement, base, crop);
  const x = Math.round(normalized.x);
  const y = Math.round(normalized.y);
  const width = Math.round(normalized.width);
  const height = Math.round(normalized.height);
  const fullCrop = crop.x === 0 && crop.y === 0 && crop.width === natural.width && crop.height === natural.height;
  const cropFilter = fullCrop ? '' : `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},`;
  const filterGraph = `[1:v]${cropFilter}scale=${width}:${height}[overlay];[0:v][overlay]overlay=${x}:${y},split[gif][palette_src];[palette_src]palettegen[palette];[gif][palette]paletteuse`;

  return {
    placement: { x, y, width, height },
    filterGraph,
  };
};
