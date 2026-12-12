import {
  blurField,
  dilateField,
  emptyField,
  gaussianBlur,
  gaussianBlurBinarySpans,
  resizeArea,
  roundHalfEven,
  type Field,
} from './pixelOps';
import type { GlyphSet, TextLayer } from './textLayer';

/**
 * Remakes who_is_this_kid.gif with a picture over the kid's face and "KID" swapped for any word, the
 * way tools/who-is-this-kid/who_is_this.py does.
 *
 * tools/who-is-this-kid/build_template.py did everything that depends on neither the picture nor the
 * word: it tracked the face, painted "KID" out (`patch`), fitted the end-of-clip colour regrade, and
 * measured each caption frame. Per frame this module draws, in the script's order: source frame,
 * patch, picture, the caption pixels restored over the picture, then the word with its glow (and the
 * '?' or the copied '*'). Arithmetic follows the script, including NumPy's float32/float64 types and
 * `astype(np.uint8)` truncation.
 */

/** A crop stored in a sheet image at `(0, sheetY)` that belongs at `(x, y)` in the frame. */
export interface SheetCrop {
  x: number;
  y: number;
  width: number;
  height: number;
  sheetY: number;
}

/** "WHO IS THIS KID?" fading in: how far the word and the '?' have faded in (1 = fully). */
export interface QuestionCaption {
  kind: 'question';
  wordAlpha: number;
  markAlpha: number;
}

/** "*RANDOM KID*" zooming in: its measured extent, red strength, baseline row and colour (RGB). */
export interface LabelCaption {
  kind: 'label';
  left: number;
  right: number;
  strength: number;
  baseline: number;
  color: [number, number, number];
}

export interface TemplateFrame {
  /** Smoothed face box: centre x, centre y, width. */
  face?: [number, number, number];
  /** Per RGB channel `[gain, offset]` applied to the picture to follow the clip's white flash and regrade. */
  regrade?: [number, number][];
  patch?: SheetCrop;
  caption?: QuestionCaption | LabelCaption;
}

export interface WhoIsThisKidTemplate {
  width: number;
  height: number;
  fps: number;
  source: string;
  patches: { file: string; size: [number, number] };
  /** The glyph data file (see textLayer.ts). */
  glyphs: string;
  /** Where "*RANDOM KID*" sits in its final frame, which the zooming frames are mapped against. */
  label: { referenceLeft: number; referenceRight: number; referenceBaseline: number };
  /** The frame the page places the picture on (its still is src/assets/who-is-this-kid/editor-frame.jpg). */
  editor: { frame: number };
  frames: TemplateFrame[];
}

/** The template's images decoded: every source frame as RGB and `patches` as RGB. */
export interface TemplatePixels {
  frames: Uint8Array;
  patches: Uint8Array;
}

export const pictureShapes = ['auto', 'circle', 'square', 'alpha'] as const;
export type PictureShape = (typeof pictureShapes)[number];

/** The picture ready to paste: RGB bytes and a 0-1 paste mask, both `width` x `height`. */
export interface Picture {
  width: number;
  height: number;
  rgb: Uint8Array;
  mask: Float32Array;
}

/** The part of the picture that is used, in the picture's whole pixels. */
export interface PictureCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PictureOptions {
  crop: PictureCrop;
  /** auto: the picture's own transparency if it has any, else a feathered circle (an ellipse for a rectangle). */
  shape: PictureShape;
  /** Pictures wider than this are shrunk to it first; see `pictureSizeLimit`. */
  maxSize: number;
}

/** Where the picture goes relative to the tracked face, in face widths. */
export interface PicturePlacement {
  /** Picture width; 1.6 covers the face with some margin, as the original script did. */
  scale: number;
  offsetX: number;
  offsetY: number;
}

/** The largest centred square: the original script's crop. */
export const centeredCrop = (width: number, height: number): PictureCrop => {
  const size = Math.min(width, height);
  return { x: Math.floor((width - size) / 2), y: Math.floor((height - size) / 2), width: size, height: size };
};

/**
 * The widest picture worth keeping for a paste `scale`: four times the widest pasted picture. Shrinking
 * a phone photo to it first keeps each frame's resize and the edge feathering fast without visibly
 * changing the result.
 */
export const pictureSizeLimit = (template: WhoIsThisKidTemplate, scale: number) =>
  4 * Math.max(...template.frames.map((frame) => (frame.face ? Math.trunc(frame.face[2] * scale) : 0)));

// 252 / 255 = 0.9882 < 0.99 <= 253 / 255 = 0.9922, matching Pillow's `< 0.99` check on uint8 alpha.
const ALPHA_OPAQUE_BYTE = 253;
const ALPHA_AUTO_SHARE = 0.02;
const MAX_BYTE = 255;
const ELLIPSE_SCAN_MARGIN = 2;

/** What `auto` means for this crop: the picture's own transparency if over 2% of it is see-through. */
export const resolvePictureShape = (
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  crop: PictureCrop,
  shape: PictureShape,
) => {
  if (shape !== 'auto') {
    return shape;
  }
  const total = crop.width * crop.height;
  const rowStart = Math.max(crop.y, 0);
  const rowEnd = Math.min(crop.y + crop.height, height);
  const colStart = Math.max(crop.x, 0);
  const colEnd = Math.min(crop.x + crop.width, width);
  const insideRows = Math.max(0, rowEnd - rowStart);
  const insideCols = Math.max(0, colEnd - colStart);
  // Past the image edge counts as transparent, as Pillow's crop pads it.
  let translucent = total - insideRows * insideCols;
  const earlyThreshold = total * ALPHA_AUTO_SHARE + 1;
  if (translucent > earlyThreshold) {
    return 'alpha';
  }
  for (let row = rowStart; row < rowEnd; row += 1) {
    let alphaIndex = (row * width + colStart) * 4 + 3;
    for (let column = colStart; column < colEnd; column += 1, alphaIndex += 4) {
      if ((rgba[alphaIndex] ?? 0) < ALPHA_OPAQUE_BYTE) {
        translucent += 1;
        if (translucent > earlyThreshold) {
          return 'alpha';
        }
      }
    }
  }
  return translucent / total > ALPHA_AUTO_SHARE ? 'alpha' : 'circle';
};

/**
 * The original script's `load_pfp`, from RGBA pixels (EXIF rotation already applied by the browser).
 * The script only took squares; a rectangular crop gets the ellipse that its circle stretches to.
 */
export const preparePicture = (
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  { crop, shape, maxSize }: PictureOptions,
): Picture => {
  const cropWidth = Math.max(1, crop.width);
  const cropHeight = Math.max(1, crop.height);

  // Like Pillow's crop, anything past the image edge is transparent black.
  let rgb = new Uint8Array(cropWidth * cropHeight * 3);
  let alpha = new Float32Array(cropWidth * cropHeight);
  const yStart = Math.max(0, -crop.y);
  const yEnd = Math.min(cropHeight, height - crop.y);
  const xStart = Math.max(0, -crop.x);
  const xEnd = Math.min(cropWidth, width - crop.x);
  const insideRows = Math.max(0, yEnd - yStart);
  const insideCols = Math.max(0, xEnd - xStart);
  const countTransparency = shape === 'auto' && crop.width === cropWidth && crop.height === cropHeight;
  let translucent = cropWidth * cropHeight - insideRows * insideCols;

  for (let y = yStart; y < yEnd; y += 1) {
    const sy = crop.y + y;
    let srcIndex = (sy * width + crop.x + xStart) * 4;
    let dstPixel = y * cropWidth + xStart;
    let dstRgb = dstPixel * 3;
    if (countTransparency) {
      for (let x = xStart; x < xEnd; x += 1, srcIndex += 4, dstPixel += 1, dstRgb += 3) {
        rgb[dstRgb] = rgba[srcIndex] ?? 0;
        rgb[dstRgb + 1] = rgba[srcIndex + 1] ?? 0;
        rgb[dstRgb + 2] = rgba[srcIndex + 2] ?? 0;
        const a = rgba[srcIndex + 3] ?? 0;
        alpha[dstPixel] = a / MAX_BYTE;
        if (a < ALPHA_OPAQUE_BYTE) {
          translucent += 1;
        }
      }
    } else {
      for (let x = xStart; x < xEnd; x += 1, srcIndex += 4, dstPixel += 1, dstRgb += 3) {
        rgb[dstRgb] = rgba[srcIndex] ?? 0;
        rgb[dstRgb + 1] = rgba[srcIndex + 1] ?? 0;
        rgb[dstRgb + 2] = rgba[srcIndex + 2] ?? 0;
        alpha[dstPixel] = (rgba[srcIndex + 3] ?? 0) / MAX_BYTE;
      }
    }
  }
  const resolvedShape = countTransparency
    ? translucent / (crop.width * crop.height) > ALPHA_AUTO_SHARE
      ? 'alpha'
      : 'circle'
    : resolvePictureShape(rgba, width, height, crop, shape);

  let outWidth = cropWidth;
  let outHeight = cropHeight;
  if (cropWidth > maxSize) {
    outWidth = maxSize;
    outHeight = Math.max(1, Math.round((cropHeight * maxSize) / cropWidth));
    rgb = resizeArea(rgb, cropWidth, cropHeight, 3, outWidth, outHeight);
    alpha = resizeArea(alpha, cropWidth, cropHeight, 1, outWidth, outHeight);
  }
  if (resolvedShape === 'alpha') {
    return { width: outWidth, height: outHeight, rgb, mask: alpha };
  }

  // A shrunk picture gets the circle and feather the full-size crop would have had, scaled down.
  const factor = outWidth / cropWidth;
  const side = Math.min(cropWidth, cropHeight);
  const rowStarts = new Int32Array(outHeight);
  const rowEnds = new Int32Array(outHeight);
  if (resolvedShape === 'square') {
    rowEnds.fill(outWidth);
  } else {
    const margin = Math.max(2, Math.floor(side / 60));
    const centerX = Math.floor(cropWidth / 2) * factor;
    const centerY = Math.floor(cropHeight / 2) * factor;
    const radiusX = (Math.floor(cropWidth / 2) - margin) * factor;
    const radiusY = (Math.floor(cropHeight / 2) - margin) * factor;
    if (radiusX !== 0 && radiusY !== 0) {
      const absRadiusX = Math.abs(radiusX);
      for (let y = 0; y < outHeight; y += 1) {
        const dy = (y - centerY) / radiusY;
        const dy2 = dy * dy;
        if (dy2 > 1) {
          continue;
        }
        const halfSpan = Math.sqrt(1 - dy2) * absRadiusX;
        let left = Math.max(0, Math.floor(centerX - halfSpan) - ELLIPSE_SCAN_MARGIN);
        let right = Math.min(outWidth, Math.ceil(centerX + halfSpan) + ELLIPSE_SCAN_MARGIN);
        // Refine bounds with the exact ellipse predicate so every boundary pixel matches cv2.circle.
        while (left < right) {
          const dx = (left - centerX) / radiusX;
          if (dx * dx + dy2 <= 1) break;
          left += 1;
        }
        while (right > left) {
          const dx = (right - 1 - centerX) / radiusX;
          if (dx * dx + dy2 <= 1) break;
          right -= 1;
        }
        rowStarts[y] = left;
        rowEnds[y] = right;
      }
    }
  }
  const mask = gaussianBlurBinarySpans(outWidth, outHeight, Math.max(1, side / 90) * factor, rowStarts, rowEnds);
  for (let i = 0; i < mask.length; i += 1) {
    mask[i] = mask[i]! * alpha[i]!;
  }
  return { width: outWidth, height: outHeight, rgb, mask };
};

const f32 = Math.fround;

/** `np.clip(value, 0, 255).astype(np.uint8)`. */
const toByte = (value: number) => (value <= 0 ? 0 : value >= MAX_BYTE ? MAX_BYTE : value | 0);

/** Copy a sheet crop's RGB pixels into the frame. */
const drawCrop = (frame: Uint8Array, frameWidth: number, sheet: Uint8Array, sheetWidth: number, crop: SheetCrop) => {
  for (let y = 0; y < crop.height; y += 1) {
    const from = (crop.sheetY + y) * sheetWidth * 3;
    frame.set(sheet.subarray(from, from + crop.width * 3), ((crop.y + y) * frameWidth + crop.x) * 3);
  }
};

interface ResizedSprite {
  sprite: Uint8Array;
  mask: Float32Array;
}

const MAX_CACHED_SPRITES = 32;
const BYTES_PER_SPRITE_PIXEL = 7;
const MAX_CACHED_SPRITE_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_SPRITE_BYTES = 4 * 1024 * 1024;

/** Caller-owned cache of resized sprites for an immutable `Picture`, bounded by count and bytes. */
export interface SpriteCache {
  get: (picture: Picture, spriteWidth: number, spriteHeight: number) => ResizedSprite;
}

export const createSpriteCache = (): SpriteCache => {
  const entries = new Map<string, ResizedSprite>();
  let cachedBytes = 0;
  let owner: Picture | null = null;
  return {
    get(picture, spriteWidth, spriteHeight) {
      if (owner !== picture) {
        entries.clear();
        cachedBytes = 0;
        owner = picture;
      }
      const key = `${spriteWidth}x${spriteHeight}`;
      const existing = entries.get(key);
      if (existing) {
        return existing;
      }
      const resized: ResizedSprite = {
        sprite: resizeArea(picture.rgb, picture.width, picture.height, 3, spriteWidth, spriteHeight),
        mask: resizeArea(picture.mask, picture.width, picture.height, 1, spriteWidth, spriteHeight),
      };
      const spriteBytes = spriteWidth * spriteHeight * BYTES_PER_SPRITE_PIXEL;
      if (spriteBytes <= MAX_SINGLE_SPRITE_BYTES) {
        if (entries.size >= MAX_CACHED_SPRITES || cachedBytes + spriteBytes > MAX_CACHED_SPRITE_BYTES) {
          entries.clear();
          cachedBytes = 0;
        }
        entries.set(key, resized);
        cachedBytes += spriteBytes;
      }
      return resized;
    },
  };
};

/** The original script's `paste_face`, moved by the placement's offsets, with the template's regrade. */
const pastePicture = (
  frame: Uint8Array,
  width: number,
  height: number,
  picture: Picture,
  face: [number, number, number],
  regrade: [number, number][] | undefined,
  { scale, offsetX, offsetY }: PicturePlacement,
  spriteCache?: SpriteCache,
) => {
  const [cx, cy, s] = face;
  // The picture's width follows the face; its height keeps the crop's proportions.
  const spriteWidth = Math.max(4, Math.trunc(s * scale));
  const spriteHeight = Math.max(4, Math.trunc((s * scale * picture.height) / picture.width));
  const x0 = roundHalfEven(cx + offsetX * s - spriteWidth / 2);
  const y0 = roundHalfEven(cy + offsetY * s - spriteHeight / 2 - s * 0.08);
  const yStart = Math.max(y0, 0);
  const yEnd = Math.min(y0 + spriteHeight, height);
  const xStart = Math.max(x0, 0);
  const xEnd = Math.min(x0 + spriteWidth, width);
  if (yStart >= yEnd || xStart >= xEnd) {
    return;
  }
  const { sprite, mask } = spriteCache
    ? spriteCache.get(picture, spriteWidth, spriteHeight)
    : {
        sprite: resizeArea(picture.rgb, picture.width, picture.height, 3, spriteWidth, spriteHeight),
        mask: resizeArea(picture.mask, picture.width, picture.height, 1, spriteWidth, spriteHeight),
      };

  if (regrade) {
    // spr[..., c] * float(gain) + float(offset) on a float32 array: both scalars become float32.
    const g0 = f32(regrade[0]?.[0] ?? 1);
    const o0 = f32(regrade[0]?.[1] ?? 0);
    const g1 = f32(regrade[1]?.[0] ?? 1);
    const o1 = f32(regrade[1]?.[1] ?? 0);
    const g2 = f32(regrade[2]?.[0] ?? 1);
    const o2 = f32(regrade[2]?.[1] ?? 0);
    for (let y = yStart; y < yEnd; y += 1) {
      let i = (y - y0) * spriteWidth + (xStart - x0);
      let sIdx = i * 3;
      let d = (y * width + xStart) * 3;
      for (let x = xStart; x < xEnd; x += 1, i += 1, sIdx += 3, d += 3) {
        const m = mask[i] ?? 0;
        if (m === 0) {
          continue;
        }
        const v0 = f32(f32((sprite[sIdx] ?? 0) * g0) + o0);
        const v1 = f32(f32((sprite[sIdx + 1] ?? 0) * g1) + o1);
        const v2 = f32(f32((sprite[sIdx + 2] ?? 0) * g2) + o2);
        if (m === 1) {
          frame[d] = toByte(v0);
          frame[d + 1] = toByte(v1);
          frame[d + 2] = toByte(v2);
          continue;
        }
        const invM = f32(1 - m);
        frame[d] = toByte(f32(f32((frame[d] ?? 0) * invM) + f32(v0 * m)));
        frame[d + 1] = toByte(f32(f32((frame[d + 1] ?? 0) * invM) + f32(v1 * m)));
        frame[d + 2] = toByte(f32(f32((frame[d + 2] ?? 0) * invM) + f32(v2 * m)));
      }
    }
    return;
  }

  for (let y = yStart; y < yEnd; y += 1) {
    let i = (y - y0) * spriteWidth + (xStart - x0);
    let sIdx = i * 3;
    let d = (y * width + xStart) * 3;
    for (let x = xStart; x < xEnd; x += 1, i += 1, sIdx += 3, d += 3) {
      const m = mask[i] ?? 0;
      if (m === 0) {
        continue;
      }
      if (m === 1) {
        frame[d] = sprite[sIdx] ?? 0;
        frame[d + 1] = sprite[sIdx + 1] ?? 0;
        frame[d + 2] = sprite[sIdx + 2] ?? 0;
        continue;
      }
      const invM = f32(1 - m);
      frame[d] = toByte(f32(f32((frame[d] ?? 0) * invM) + f32((sprite[sIdx] ?? 0) * m)));
      frame[d + 1] = toByte(f32(f32((frame[d + 1] ?? 0) * invM) + f32((sprite[sIdx + 1] ?? 0) * m)));
      frame[d + 2] = toByte(f32(f32((frame[d + 2] ?? 0) * invM) + f32((sprite[sIdx + 2] ?? 0) * m)));
    }
  }
};

/**
 * The script's `composite(img, alpha, color)`. NumPy keeps `alpha` in float32 unless the script
 * multiplied it by a NumPy float64 scalar. Passing `scale` fuses that float64 multiply in place.
 */
const composite = (frame: Uint8Array, width: number, alpha: Field, color: readonly number[], scale?: number) => {
  const { width: fieldWidth, height: fieldHeight, x: fieldX, y: fieldY, data } = alpha;
  if (fieldWidth <= 0 || fieldHeight <= 0 || scale === 0) {
    return;
  }
  const c0 = f32(color[0] ?? 0);
  const c1 = f32(color[1] ?? 0);
  const c2 = f32(color[2] ?? 0);

  if (scale === undefined && data instanceof Float32Array) {
    for (let row = 0; row < fieldHeight; row += 1) {
      const rowBase = row * fieldWidth;
      let d = ((fieldY + row) * width + fieldX) * 3;
      for (let column = 0; column < fieldWidth; column += 1, d += 3) {
        const a = data[rowBase + column]!;
        if (a === 0) {
          continue;
        }
        const invA = f32(1 - a);
        frame[d] = toByte(f32(f32(frame[d]! * invA) + f32(c0 * a)));
        frame[d + 1] = toByte(f32(f32(frame[d + 1]! * invA) + f32(c1 * a)));
        frame[d + 2] = toByte(f32(f32(frame[d + 2]! * invA) + f32(c2 * a)));
      }
    }
    return;
  }

  const factor = scale ?? 1;
  for (let row = 0; row < fieldHeight; row += 1) {
    const rowBase = row * fieldWidth;
    let d = ((fieldY + row) * width + fieldX) * 3;
    for (let column = 0; column < fieldWidth; column += 1, d += 3) {
      const a = data[rowBase + column]! * factor;
      if (a === 0) {
        continue;
      }
      const invA = 1 - a;
      frame[d] = toByte(frame[d]! * invA + c0 * a);
      frame[d + 1] = toByte(frame[d + 1]! * invA + c1 * a);
      frame[d + 2] = toByte(frame[d + 2]! * invA + c2 * a);
    }
  }
};

/** Scale a freshly allocated float32 field by a Python float scalar in place. */
const scalePythonFloatInPlace = (field: Field, scalar: number): Field => {
  const s = f32(scalar);
  const { data } = field;
  for (let i = 0; i < data.length; i += 1) {
    data[i] = f32((data[i] ?? 0) * s);
  }
  return field;
};

/** Scale a freshly allocated float32 field by a Python float scalar and clamp to `[0, 1]` in place. */
const scaleAndClip01InPlace = (field: Field, scalar: number): Field => {
  const s = f32(scalar);
  const { data } = field;
  for (let i = 0; i < data.length; i += 1) {
    const value = f32((data[i] ?? 0) * s);
    data[i] = value <= 0 ? 0 : value >= 1 ? 1 : value;
  }
  return field;
};

/** The script's `glow(alpha, grow, blur)`: dilate, then blur. */
const glow = (field: Field, grow: number, sigma: number, width: number, height: number) =>
  blurField(dilateField(field, grow, width, height), sigma, width, height);

/** Build a tightly cropped 0/1 field from matching `(x, y)` coordinates collected in `xs` and `ys`. */
const tightMaskField = (
  xs: Int32Array,
  ys: Int32Array,
  count: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): Field => {
  if (count === 0) {
    return emptyField();
  }
  const fieldWidth = maxX - minX + 1;
  const fieldHeight = maxY - minY + 1;
  const data = new Float32Array(fieldWidth * fieldHeight);
  for (let i = 0; i < count; i += 1) {
    data[((ys[i] ?? 0) - minY) * fieldWidth + ((xs[i] ?? 0) - minX)] = 1;
  }
  return { x: minX, y: minY, width: fieldWidth, height: fieldHeight, data };
};

/** `img = np.clip(img * (1 - rmf) + orig * rmf, 0, 255)` with the script's feathered restore mask. */
const restoreCaption = (frame: Uint8Array, source: Uint8Array, width: number, height: number, restore: Field) => {
  if (restore.width <= 0 || restore.height <= 0) {
    return;
  }
  const rmf = blurField(dilateField(restore, 3, width, height), 0.7, width, height);
  const { width: fieldWidth, height: fieldHeight, x: fieldX, y: fieldY, data } = rmf;
  for (let row = 0; row < fieldHeight; row += 1) {
    const rowBase = row * fieldWidth;
    let d = ((fieldY + row) * width + fieldX) * 3;
    for (let column = 0; column < fieldWidth; column += 1, d += 3) {
      const r = data[rowBase + column] ?? 0;
      if (r === 0) {
        continue;
      }
      const invR = f32(1 - r);
      frame[d] = toByte(f32(f32((frame[d] ?? 0) * invR) + f32((source[d] ?? 0) * r)));
      frame[d + 1] = toByte(f32(f32((frame[d + 1] ?? 0) * invR) + f32((source[d + 1] ?? 0) * r)));
      frame[d + 2] = toByte(f32(f32((frame[d + 2] ?? 0) * invR) + f32((source[d + 2] ?? 0) * r)));
    }
  }
};

// who_is_this.py's caption constants, RGB.
const QUESTION_BOX: [number, number, number, number] = [0, 272, 293, 316];
const QUESTION_GLOW: [number, number, number] = [75, 0, 70];
const QUESTION_WORD: [number, number, number] = [215, 4, 215];
const QUESTION_MARK_SHADOW: [number, number, number] = [40, 30, 40];
const QUESTION_MARK: [number, number, number] = [245, 245, 245];
const LABEL_GLOW: [number, number, number] = [90, 10, 25];
const LABEL_ROWS = [118, 166] as const;
const LABEL_RESTORE_BOTTOM = 245;

/** The zooming caption's mapping from its final frame's x to this frame's (`mp` in the script). */
const labelGeometry = (template: WhoIsThisKidTemplate, caption: LabelCaption) => {
  const { referenceLeft, referenceRight } = template.label;
  const scale = (caption.right - caption.left) / (referenceRight - referenceLeft);
  const centre = (caption.left + caption.right) / 2;
  const map = (x: number) => centre + (x - (referenceLeft + referenceRight) / 2) * scale;
  return { scale, map };
};

export type WordProblem =
  { kind: 'empty' } | { kind: 'unsupported'; characters: string[] } | { kind: 'too-wide' } | { kind: 'no-ink' };

/** The script's `args.word.upper()`, from the word as typed (composed first, so accents stay one character). */
export const captionWord = (typed: string) => typed.normalize('NFC').trim().toUpperCase();

/**
 * The word drawn into each caption frame. Layers depend only on the word and the frame's caption, so
 * they are computed once per word and shared by every render.
 */
export interface Captions {
  /** Why the word cannot be drawn the way the script would draw it, or null. */
  problem: WordProblem | null;
  draw: (frame: Uint8Array, source: Uint8Array, index: number) => void;
}

interface QuestionEffects {
  textAlpha: Field;
  glowAlpha: Field;
  markAlpha: Field;
  shadowAlpha: Field;
}

interface LabelEffects {
  map: (x: number) => number;
  starLeft: number;
  starRight: number;
  starX: number;
  fade: number;
  glowAlpha: Field;
  textAlpha: Field;
  textScale: number | undefined;
}

export const createCaptions = (template: WhoIsThisKidTemplate, glyphs: GlyphSet, word: string): Captions => {
  const { width, height } = template;
  const layers = new Map<string, TextLayer>();
  const layer = (text: string, capHeight: number, x0: number, baseY: number, track: number) => {
    const key = [text, capHeight, x0, baseY, track].join('|');
    let value = layers.get(key);
    if (!value) {
      value = glyphs.layer(text, capHeight, x0, baseY, track, width, height);
      layers.set(key, value);
    }
    return value;
  };

  const question = () => {
    const text = layer(word, 19, 302, 307.5, 2.2);
    return { text, mark: layer('?', 19, text.end + 4.5, 307.5, 0) };
  };

  const label = (caption: LabelCaption) => {
    const { scale, map } = labelGeometry(template, caption);
    const sharp = layer(
      word,
      23 * scale,
      map(244),
      154 + (caption.baseline - template.label.referenceBaseline),
      2 * scale,
    );
    // (sharp > 0.3).any(0).nonzero()[0].max(): the word's last inked column.
    const threshold = f32(0.3);
    let last = -1;
    for (let column = sharp.alpha.width - 1; column >= 0 && last < 0; column -= 1) {
      for (let row = 0; row < sharp.alpha.height; row += 1) {
        if ((sharp.alpha.data[row * sharp.alpha.width + column] ?? 0) > threshold) {
          last = sharp.alpha.x + column;
          break;
        }
      }
    }
    const starLeft = Math.trunc(map(58));
    const starRight = Math.trunc(map(74)) + 1;
    const starX = last < 0 ? -1 : last + roundHalfEven(2 * scale);
    return { map, sharp, last, starLeft, starRight, starX };
  };

  const problem = ((): WordProblem | null => {
    if (!word) {
      return { kind: 'empty' };
    }
    const characters = glyphs.unsupported(word);
    if (characters.length) {
      return { kind: 'unsupported', characters };
    }
    for (const frame of template.frames) {
      if (frame.caption?.kind === 'question') {
        const { text, mark } = question();
        if (text.clipped || mark.clipped) {
          return { kind: 'too-wide' };
        }
      } else if (frame.caption?.kind === 'label') {
        const { sharp, last, starLeft, starRight, starX } = label(frame.caption);
        if (last < 0) {
          return { kind: 'no-ink' };
        }
        // The script copies the '*' after the word; it has to fit in the frame too.
        if (sharp.clipped || starX + (starRight - starLeft) > width) {
          return { kind: 'too-wide' };
        }
      }
    }
    return null;
  })();

  let cachedQuestion: QuestionEffects | null = null;
  const cachedLabels = new Map<string, LabelEffects>();
  // Reusable scratch buffers for tight-bbox restore masks across caption frames.
  const maxMaskPixels = Math.max(
    (QUESTION_BOX[2] - QUESTION_BOX[0]) * (QUESTION_BOX[3] - QUESTION_BOX[1]),
    width * LABEL_RESTORE_BOTTOM,
  );
  let maskXs: Int32Array | null = null;
  let maskYs: Int32Array | null = null;
  const ensureMaskScratch = () => {
    maskXs ??= new Int32Array(maxMaskPixels);
    maskYs ??= new Int32Array(maxMaskPixels);
    return [maskXs, maskYs] as const;
  };

  const getQuestionEffects = (): QuestionEffects => {
    if (!cachedQuestion) {
      const { text, mark } = question();
      cachedQuestion = {
        textAlpha: text.alpha,
        glowAlpha: scaleAndClip01InPlace(glow(text.alpha, 5, 3, width, height), 0.85),
        markAlpha: mark.alpha,
        shadowAlpha: scalePythonFloatInPlace(
          blurField(dilateField(mark.alpha, 3, width, height), 2, width, height),
          0.35,
        ),
      };
    }
    return cachedQuestion;
  };

  const getLabelEffects = (caption: LabelCaption): LabelEffects => {
    const key = [
      caption.left,
      caption.right,
      caption.baseline,
      caption.strength,
      template.label.referenceLeft,
      template.label.referenceRight,
      template.label.referenceBaseline,
    ].join('|');
    let cached = cachedLabels.get(key);
    if (!cached) {
      const { map, sharp, starLeft, starRight, starX } = label(caption);
      // fade = np.clip((strength - 40) / 130.0, 0, 1) is a NumPy float64, so both products are float64.
      const fade = Math.min(Math.max((caption.strength - 40) / 130, 0), 1);
      const blurred = fade < 0.95 ? blurField(sharp.alpha, 0.3 + 2 * (1 - fade), width, height) : sharp.alpha;
      cached = {
        map,
        starLeft,
        starRight,
        starX,
        fade,
        glowAlpha: scaleAndClip01InPlace(glow(sharp.alpha, 5, 3.5, width, height), 0.7),
        textAlpha: blurred,
        textScale: fade < 0.95 ? 0.55 + 0.45 * fade : undefined,
      };
      cachedLabels.set(key, cached);
    }
    return cached;
  };

  const draw = (frame: Uint8Array, source: Uint8Array, index: number) => {
    const caption = template.frames[index]?.caption;
    if (!caption || problem) {
      return;
    }
    const [xs, ys] = ensureMaskScratch();

    if (caption.kind === 'question') {
      const [qx0, qy0, qx1, qy1] = QUESTION_BOX;
      let count = 0;
      let minX = qx1;
      let maxX = qx0;
      let minY = qy1;
      let maxY = qy0;
      for (let y = qy0; y < qy1; y += 1) {
        let s = (y * width + qx0) * 3;
        for (let x = qx0; x < qx1; x += 1, s += 3) {
          const r = source[s] ?? 0;
          const g = source[s + 1] ?? 0;
          const b = source[s + 2] ?? 0;
          if ((r > 150 && b > 130 && g < 120) || (r > 175 && g > 175 && b > 175)) {
            xs[count] = x;
            ys[count] = y;
            count += 1;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      restoreCaption(frame, source, width, height, tightMaskField(xs, ys, count, minX, minY, maxX, maxY));

      const effects = getQuestionEffects();
      // `min(1.0, ratio)` returns Python float 1.0 (float32 maths) for a full fade-in, float64 ratio otherwise.
      const wordScale = caption.wordAlpha < 1 ? caption.wordAlpha : undefined;
      const markScale = caption.markAlpha < 1 ? caption.markAlpha : undefined;
      composite(frame, width, effects.glowAlpha, QUESTION_GLOW, wordScale);
      composite(frame, width, effects.textAlpha, QUESTION_WORD, wordScale);
      composite(frame, width, effects.shadowAlpha, QUESTION_MARK_SHADOW, markScale);
      composite(frame, width, effects.markAlpha, QUESTION_MARK, markScale);
      return;
    }

    const effects = getLabelEffects(caption);
    const { map, starLeft, starRight, starX } = effects;
    const cutLeft = Math.trunc(map(240));
    const cutRight = Math.trunc(map(316)) + 2;
    const arrowRight = Math.trunc(map(252));
    const labelBottom = LABEL_ROWS[1];
    let count = 0;
    let minX = width;
    let maxX = 0;
    let minY = LABEL_RESTORE_BOTTOM;
    let maxY = 0;
    for (let y = 0; y < LABEL_RESTORE_BOTTOM; y += 1) {
      const inCaptionRows = y < labelBottom;
      const rowXEnd = inCaptionRows ? width : Math.min(arrowRight, width);
      let s = y * width * 3;
      for (let x = 0; x < rowXEnd; x += 1, s += 3) {
        if (inCaptionRows && x >= cutLeft && x < cutRight) {
          continue;
        }
        const r = source[s] ?? 0;
        const g = source[s + 1] ?? 0;
        const b = source[s + 2] ?? 0;
        if (r - g > 60 && r - b > 40) {
          xs[count] = x;
          ys[count] = y;
          count += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    restoreCaption(frame, source, width, height, tightMaskField(xs, ys, count, minX, minY, maxX, maxY));

    composite(frame, width, effects.glowAlpha, LABEL_GLOW, effects.fade);
    composite(frame, width, effects.textAlpha, caption.color, effects.textScale);

    // The trailing '*': the caption's own leading asterisk, copied after the word.
    const [top, bottom] = LABEL_ROWS;
    const starSpan = starRight - starLeft;
    const starWidth = Math.min(starSpan, width - starX);
    const rows = bottom - top;
    const starMask = new Float32Array(rows * starSpan);
    const starThreshold = 0.6 * caption.strength;
    for (let y = 0; y < rows; y += 1) {
      let s = ((top + y) * width + starLeft) * 3;
      const rowBase = y * starSpan;
      for (let x = 0; x < starSpan; x += 1, s += 3) {
        if ((source[s] ?? 0) - (source[s + 1] ?? 0) > starThreshold) {
          starMask[rowBase + x] = 1;
        }
      }
    }
    const pm = gaussianBlur(starMask, starSpan, rows, 0.6);
    for (let y = 0; y < rows; y += 1) {
      const rowBase = y * starSpan;
      let s = ((top + y) * width + starLeft) * 3;
      let d = ((top + y) * width + starX) * 3;
      for (let x = 0; x < starWidth; x += 1, s += 3, d += 3) {
        const m = pm[rowBase + x] ?? 0;
        if (m === 0) {
          continue;
        }
        const invM = f32(1 - m);
        frame[d] = toByte(f32(f32((frame[d] ?? 0) * invM) + f32((source[s] ?? 0) * m)));
        frame[d + 1] = toByte(f32(f32((frame[d + 1] ?? 0) * invM) + f32((source[s + 1] ?? 0) * m)));
        frame[d + 2] = toByte(f32(f32((frame[d + 2] ?? 0) * invM) + f32((source[s + 2] ?? 0) * m)));
      }
    }
  };

  return { problem, draw };
};

/**
 * Frame `index` of the remake as RGB bytes. When `target` is given, it must have length
 * `width * height * 3` and must not overlap `pixels.frames`'s slice for this frame.
 */
export const composeFrame = (
  template: WhoIsThisKidTemplate,
  pixels: TemplatePixels,
  index: number,
  picture: Picture,
  {
    placement,
    captions,
    target,
    spriteCache,
  }: { placement: PicturePlacement; captions: Captions; target?: Uint8Array; spriteCache?: SpriteCache },
) => {
  const { width, height } = template;
  const entry = template.frames[index];
  const frameBytes = width * height * 3;
  const source = pixels.frames.subarray(index * frameBytes, (index + 1) * frameBytes);
  let frame: Uint8Array;
  if (target) {
    if (target.length !== frameBytes) {
      throw new RangeError(`Expected target buffer of length ${frameBytes}, got ${target.length}.`);
    }
    const overlapsSource =
      target.buffer === source.buffer &&
      target.byteOffset < source.byteOffset + source.byteLength &&
      target.byteOffset + target.byteLength > source.byteOffset;
    if (overlapsSource) {
      throw new RangeError('Target buffer must not overlap source frame pixels.');
    }
    target.set(source);
    frame = target;
  } else {
    frame = source.slice();
  }
  if (!entry) {
    return frame;
  }
  if (entry.patch) {
    drawCrop(frame, width, pixels.patches, template.patches.size[0], entry.patch);
  }
  if (entry.face) {
    pastePicture(frame, width, height, picture, entry.face, entry.regrade, placement, spriteCache);
  }
  captions.draw(frame, source, index);
  return frame;
};
