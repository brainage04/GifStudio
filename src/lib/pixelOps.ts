/**
 * The OpenCV calls the WhoIsThisKid compositor makes, reproduced with OpenCV's border handling and
 * rounding so the browser remake matches the original Python script.
 */

/**
 * A rectangle of single-channel values in frame pixels; the frame is 0 everywhere outside it. The
 * script's arrays are float32 unless NumPy promoted them to float64, and the data type says which.
 */
export interface Field {
  x: number;
  y: number;
  width: number;
  height: number;
  data: Float32Array | Float64Array;
}

export const emptyField = (): Field => ({ x: 0, y: 0, width: 0, height: 0, data: new Float32Array(0) });

/** Python's `round()` and OpenCV's `cvRound`: halves go to the even neighbour. */
export const roundHalfEven = (value: number) => {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction !== 0.5) {
    return fraction < 0.5 ? floor : floor + 1;
  }
  return floor % 2 === 0 ? floor : floor + 1;
};

const f32 = Math.fround;
const AREA_TAP_EPSILON = 1e-3;
const MAX_BYTE = 255;
const MAX_SCRATCH_F32 = 2_500_000;
const MAX_SCRATCH_F64 = 512 * 1024;
const MAX_SCRATCH_ACC_F64 = 16 * 1024;

let scratchF32 = new Float32Array(0);
let scratchF64 = new Float64Array(0);
let scratchAccF64 = new Float64Array(0);

const getScratchF32 = (size: number) => {
  if (size > MAX_SCRATCH_F32) {
    return new Float32Array(size);
  }
  if (scratchF32.length < size) {
    scratchF32 = new Float32Array(size);
  }
  return scratchF32;
};

const getScratchF64 = (size: number) => {
  if (size > MAX_SCRATCH_F64) {
    return new Float64Array(size);
  }
  if (scratchF64.length < size) {
    scratchF64 = new Float64Array(size);
  }
  return scratchF64;
};

const getScratchAccF64 = (size: number) => {
  if (size > MAX_SCRATCH_ACC_F64) {
    return new Float64Array(size);
  }
  if (scratchAccF64.length < size) {
    scratchAccF64 = new Float64Array(size);
  }
  return scratchAccF64;
};

interface Float32Field extends Field {
  data: Float32Array;
}

/** Clamp and round a finite float64 value with `roundHalfEven` to a byte in `[0, 255]`. */
const roundHalfEvenByte = (value: number) => {
  if (value <= 0) {
    return 0;
  }
  if (value >= MAX_BYTE) {
    return MAX_BYTE;
  }
  const floor = value | 0;
  const fraction = value - floor;
  if (fraction < 0.5) {
    return floor;
  }
  if (fraction > 0.5) {
    return floor + 1;
  }
  return (floor & 1) === 0 ? floor : floor + 1;
};

/**
 * Clamp and round a non-negative finite float32 value with `roundHalfEven` to a byte in `[0, 255]`.
 * Every float32 >= 2^-24 has exact `value + 0.5` in float64, covering all half-integer ties.
 * Smaller non-negative values round `value + 0.5` to `0.5` and return `0`.
 */
const roundHalfEvenF32Byte = (value: number) => {
  if (value >= MAX_BYTE) {
    return MAX_BYTE;
  }
  const shifted = value + 0.5;
  const rounded = shifted | 0;
  return shifted === rounded ? rounded & ~1 : rounded;
};

/** OpenCV `BORDER_REFLECT_101` (`gfedcb|abcdefgh|gfedcba`), the default border for filtering. */
const reflect101 = (index: number, length: number) => {
  if (length === 1) {
    return 0;
  }
  let p = index;
  while (p < 0 || p >= length) {
    p = p < 0 ? -p : 2 * length - 2 - p;
  }
  return p;
};

/** The Gaussian kernel radius OpenCV picks for `sigma` on a float image (4 sigma each side, odd size). */
export const gaussianRadius = (sigma: number) => ((roundHalfEven(sigma * 8 + 1) | 1) - 1) / 2;

const buildGaussianKernel = (sigma: number) => {
  const radius = gaussianRadius(sigma);
  const size = radius * 2 + 1;
  const kernel = new Float64Array(size);
  let total = 0;
  const sigmaSq = sigma * sigma;
  for (let i = 0; i < size; i += 1) {
    const d = i - radius;
    const weight = Math.exp((-0.5 * d * d) / sigmaSq);
    kernel[i] = weight;
    total += weight;
  }
  for (let i = 0; i < size; i += 1) {
    kernel[i] = kernel[i]! / total;
  }
  return { radius, size, kernel };
};

const blurVerticalBand = (
  rows: Float32Array,
  out: Float32Array,
  acc: Float64Array,
  tapLines: Int32Array,
  tapWeights: Float64Array,
  tapCount: number,
  outLine: number,
  startX: number,
  endX: number,
) => {
  if (startX >= endX) {
    return;
  }
  acc.fill(0, startX, endX);
  let t = 0;
  const tapCount4 = tapCount & ~3;
  for (; t < tapCount4; t += 4) {
    const l0 = tapLines[t]!;
    const l1 = tapLines[t + 1]!;
    const l2 = tapLines[t + 2]!;
    const l3 = tapLines[t + 3]!;
    const w0 = tapWeights[t]!;
    const w1 = tapWeights[t + 1]!;
    const w2 = tapWeights[t + 2]!;
    const w3 = tapWeights[t + 3]!;
    for (let x = startX; x < endX; x += 1) {
      acc[x] = acc[x]! + rows[l0 + x]! * w0 + rows[l1 + x]! * w1 + rows[l2 + x]! * w2 + rows[l3 + x]! * w3;
    }
  }
  for (; t < tapCount; t += 1) {
    const l0 = tapLines[t]!;
    const w0 = tapWeights[t]!;
    for (let x = startX; x < endX; x += 1) {
      acc[x] = acc[x]! + rows[l0 + x]! * w0;
    }
  }
  for (let x = startX; x < endX; x += 1) {
    out[outLine + x] = acc[x]!;
  }
};

const gaussianBlurRange = (
  src: Float32Array,
  width: number,
  height: number,
  sigma: number,
  activeStartX: number,
  activeEndX: number,
  activeStartY: number,
  activeEndY: number,
) => {
  if (width <= 0 || height <= 0) {
    return new Float32Array(0);
  }
  const { radius, size, kernel } = buildGaussianKernel(sigma);

  // Output columns outside [outStartX, outEndX) only read zeros from the horizontal padding.
  const outStartX = activeStartX > radius ? activeStartX - radius : 0;
  const outEndX = width - activeEndX > radius ? activeEndX + radius : width;
  const totalPixels = width * height;
  const rows = getScratchF32(totalPixels);
  const leftEnd = Math.min(radius, outEndX);
  const interiorStart = Math.max(outStartX, radius);
  const interiorEnd = Math.max(interiorStart, Math.min(outEndX, width - radius));
  const size4 = size & ~3;

  for (let y = activeStartY; y < activeEndY; y += 1) {
    const line = y * width;
    for (let x = outStartX; x < leftEnd; x += 1) {
      let sum = 0;
      for (let k = 0; k < size; k += 1) {
        sum += src[line + reflect101(x + k - radius, width)]! * kernel[k]!;
      }
      rows[line + x] = sum;
    }
    for (let x = interiorStart; x < interiorEnd; x += 1) {
      let sum = 0;
      const base = line + x - radius;
      let k = 0;
      for (; k < size4; k += 4) {
        sum =
          sum +
          src[base + k]! * kernel[k]! +
          src[base + k + 1]! * kernel[k + 1]! +
          src[base + k + 2]! * kernel[k + 2]! +
          src[base + k + 3]! * kernel[k + 3]!;
      }
      for (; k < size; k += 1) {
        sum += src[base + k]! * kernel[k]!;
      }
      rows[line + x] = sum;
    }
    for (let x = interiorEnd; x < outEndX; x += 1) {
      let sum = 0;
      for (let k = 0; k < size; k += 1) {
        sum += src[line + reflect101(x + k - radius, width)]! * kernel[k]!;
      }
      rows[line + x] = sum;
    }
  }

  const out = new Float32Array(totalPixels);
  const acc = getScratchAccF64(width);
  const tapLines = new Int32Array(size);
  const tapWeights = new Float64Array(size);
  for (let y = 0; y < height; y += 1) {
    let tapCount = 0;
    for (let k = 0; k < size; k += 1) {
      const sy = reflect101(y + k - radius, height);
      if (sy >= activeStartY && sy < activeEndY) {
        tapLines[tapCount] = sy * width;
        tapWeights[tapCount] = kernel[k]!;
        tapCount += 1;
      }
    }
    if (tapCount === 0) {
      continue;
    }
    blurVerticalBand(rows, out, acc, tapLines, tapWeights, tapCount, y * width, outStartX, outEndX);
  }
  return out;
};

/** `cv2.GaussianBlur(src, (0, 0), sigma)` on a single-channel float32 image. */
export const gaussianBlur = (src: Float32Array, width: number, height: number, sigma: number) =>
  gaussianBlurRange(src, width, height, sigma, 0, width, 0, height);

/**
 * `gaussianBlur` on a binary 0/1 mask whose row `y` is 1 on `[rowStarts[y], rowEnds[y])` and 0
 * elsewhere. Interior all-1 regions and exterior all-0 regions skip convolution while keeping exact
 * kernel summation order on every edge pixel.
 */
export const gaussianBlurBinarySpans = (
  width: number,
  height: number,
  sigma: number,
  rowStarts: Int32Array,
  rowEnds: Int32Array,
) => {
  if (width <= 0 || height <= 0) {
    return new Float32Array(0);
  }
  const { radius, size, kernel } = buildGaussianKernel(sigma);
  let hSum = 0;
  for (let k = 0; k < size; k += 1) {
    hSum += kernel[k]!;
  }
  const hConst = f32(hSum);
  let vSum = 0;
  for (let k = 0; k < size; k += 1) {
    vSum += hConst * kernel[k]!;
  }
  const vConst = f32(vSum);

  let allFull = true;
  for (let y = 0; y < height; y += 1) {
    if (rowStarts[y]! !== 0 || rowEnds[y]! !== width) {
      allFull = false;
      break;
    }
  }
  if (allFull) {
    return new Float32Array(width * height).fill(vConst);
  }

  const rows = new Float32Array(width * height);
  const hNzStart = new Int32Array(height);
  const hNzEnd = new Int32Array(height);
  const hConstStart = new Int32Array(height);
  const hConstEnd = new Int32Array(height);

  const evalHorizontalSpan = (line: number, rs: number, re: number, xStart: number, xEnd: number) => {
    const leftEnd = Math.min(radius, xEnd);
    const interiorStart = Math.max(xStart, radius);
    const interiorEnd = Math.max(interiorStart, Math.min(xEnd, width - radius));
    for (let x = xStart; x < leftEnd; x += 1) {
      let sum = 0;
      for (let k = 0; k < size; k += 1) {
        const sx = reflect101(x + k - radius, width);
        if (sx >= rs && sx < re) {
          sum += kernel[k]!;
        }
      }
      rows[line + x] = sum;
    }
    for (let x = interiorStart; x < interiorEnd; x += 1) {
      const base = x - radius;
      const kStart = Math.max(0, rs - base);
      const kEnd = Math.min(size, re - base);
      let sum = 0;
      for (let k = kStart; k < kEnd; k += 1) {
        sum += kernel[k]!;
      }
      rows[line + x] = sum;
    }
    for (let x = interiorEnd; x < xEnd; x += 1) {
      let sum = 0;
      for (let k = 0; k < size; k += 1) {
        const sx = reflect101(x + k - radius, width);
        if (sx >= rs && sx < re) {
          sum += kernel[k]!;
        }
      }
      rows[line + x] = sum;
    }
  };

  for (let y = 0; y < height; y += 1) {
    const rs = rowStarts[y]!;
    const re = rowEnds[y]!;
    if (rs >= re) {
      hNzStart[y] = width;
      hNzEnd[y] = 0;
      hConstStart[y] = width;
      hConstEnd[y] = 0;
      continue;
    }
    const line = y * width;
    if (rs === 0 && re === width) {
      rows.fill(hConst, line, line + width);
      hNzStart[y] = 0;
      hNzEnd[y] = width;
      hConstStart[y] = 0;
      hConstEnd[y] = width;
      continue;
    }
    const nzStart = rs > radius ? rs - radius : 0;
    const nzEnd = width - re > radius ? re + radius : width;
    const cStart = rs + radius;
    const cEnd = re - radius;
    hNzStart[y] = nzStart;
    hNzEnd[y] = nzEnd;
    if (cStart < cEnd) {
      hConstStart[y] = cStart;
      hConstEnd[y] = cEnd;
      evalHorizontalSpan(line, rs, re, nzStart, cStart);
      rows.fill(hConst, line + cStart, line + cEnd);
      evalHorizontalSpan(line, rs, re, cEnd, nzEnd);
    } else {
      hConstStart[y] = width;
      hConstEnd[y] = 0;
      evalHorizontalSpan(line, rs, re, nzStart, nzEnd);
    }
  }

  const out = new Float32Array(width * height);
  const acc = new Float64Array(width);
  const tapLines = new Int32Array(size);
  const tapWeights = new Float64Array(size);
  for (let y = 0; y < height; y += 1) {
    let nzStart = width;
    let nzEnd = 0;
    let cStart = 0;
    let cEnd = width;
    let tapCount = 0;
    for (let k = 0; k < size; k += 1) {
      const sy = reflect101(y + k - radius, height);
      const rNzStart = hNzStart[sy]!;
      const rNzEnd = hNzEnd[sy]!;
      if (rNzStart < rNzEnd) {
        tapLines[tapCount] = sy * width;
        tapWeights[tapCount] = kernel[k]!;
        tapCount += 1;
        if (rNzStart < nzStart) nzStart = rNzStart;
        if (rNzEnd > nzEnd) nzEnd = rNzEnd;
      }
      const rCStart = hConstStart[sy]!;
      const rCEnd = hConstEnd[sy]!;
      if (rCStart > cStart) cStart = rCStart;
      if (rCEnd < cEnd) cEnd = rCEnd;
    }
    if (tapCount === 0 || nzStart >= nzEnd) {
      continue;
    }
    const outLine = y * width;
    if (cStart < cEnd) {
      if (cStart <= nzStart && cEnd >= nzEnd) {
        out.fill(vConst, outLine + nzStart, outLine + nzEnd);
        continue;
      }
      const fillStart = Math.max(cStart, nzStart);
      const fillEnd = Math.min(cEnd, nzEnd);
      blurVerticalBand(rows, out, acc, tapLines, tapWeights, tapCount, outLine, nzStart, fillStart);
      out.fill(vConst, outLine + fillStart, outLine + fillEnd);
      blurVerticalBand(rows, out, acc, tapLines, tapWeights, tapCount, outLine, fillEnd, nzEnd);
    } else {
      blurVerticalBand(rows, out, acc, tapLines, tapWeights, tapCount, outLine, nzStart, nzEnd);
    }
  }
  return out;
};

/** `field` grown by `margin` on every side, clipped to the frame, with the new area 0. */
const grow = (field: Field, margin: number, frameWidth: number, frameHeight: number): Float32Field => {
  const x = Math.max(field.x - margin, 0);
  const y = Math.max(field.y - margin, 0);
  const width = Math.max(Math.min(field.x + field.width + margin, frameWidth) - x, 0);
  const height = Math.max(Math.min(field.y + field.height + margin, frameHeight) - y, 0);
  const data = new Float32Array(width * height);
  const offsetX = field.x - x;
  const offsetY = field.y - y;
  for (let row = 0; row < field.height; row += 1) {
    const srcStart = row * field.width;
    data.set(field.data.subarray(srcStart, srcStart + field.width), (offsetY + row) * width + offsetX);
  }
  return { x, y, width, height, data };
};

/** `cv2.dilate(src, np.ones((size, size)))` on a frame of values >= 0 that is 0 outside `field`. */
export const dilateField = (field: Field, size: number, frameWidth: number, frameHeight: number): Field => {
  if (field.width <= 0 || field.height <= 0) {
    return emptyField();
  }
  const radius = (size - 1) / 2;
  const out = grow(field, radius, frameWidth, frameHeight);
  const { width, height, data } = out;
  const activeStartY = field.y - out.y;
  const activeEndY = activeStartY + field.height;
  // A rectangle's maximum is separable; outside the frame OpenCV's border never wins the maximum.
  const rows = new Float32Array(width * height);
  for (let y = activeStartY; y < activeEndY; y += 1) {
    const line = y * width;
    for (let x = 0; x < width; x += 1) {
      let max = 0;
      const kStart = x > radius ? x - radius : 0;
      const kEnd = x + radius < width ? x + radius : width - 1;
      for (let k = kStart; k <= kEnd; k += 1) {
        const value = data[line + k]!;
        if (value > max) max = value;
      }
      rows[line + x] = max;
    }
  }

  data.fill(0);
  for (let y = 0; y < height; y += 1) {
    const outLine = y * width;
    const kStart = Math.max(y - radius, activeStartY);
    const kEnd = Math.min(y + radius, activeEndY - 1);
    for (let k = kStart; k <= kEnd; k += 1) {
      const srcLine = k * width;
      for (let x = 0; x < width; x += 1) {
        const value = rows[srcLine + x]!;
        if (value > data[outLine + x]!) {
          data[outLine + x] = value;
        }
      }
    }
  }
  return out;
};

/**
 * `cv2.GaussianBlur(src, (0, 0), sigma)` on a float32 frame that is 0 outside `field`. The blur runs
 * on the field grown by two kernel radii: wherever that crop stops short of the frame edge, its
 * mirrored border only ever reads zeros, so every value matches blurring the whole frame.
 */
export const blurField = (field: Field, sigma: number, frameWidth: number, frameHeight: number): Field => {
  if (field.width <= 0 || field.height <= 0) {
    return emptyField();
  }
  const crop = grow(field, gaussianRadius(sigma) * 2, frameWidth, frameHeight);
  const activeStartX = field.x - crop.x;
  const activeStartY = field.y - crop.y;
  return {
    ...crop,
    data: gaussianBlurRange(
      crop.data,
      crop.width,
      crop.height,
      sigma,
      activeStartX,
      activeStartX + field.width,
      activeStartY,
      activeStartY + field.height,
    ),
  };
};

/** Source pixels and weights for each output index along one axis, flattened. */
interface AxisTaps {
  index: Int32Array;
  weight: Float32Array | Float64Array;
  offsets: Int32Array;
}

/**
 * OpenCV's `INTER_AREA` taps along one axis: `computeResizeAreaTab` when the image shrinks on both
 * axes, otherwise its linear taps with area-mode offsets (OpenCV switches on both axes together).
 */
const areaTaps = (sourceSize: number, outSize: number, shrinking: boolean, stride = 1): AxisTaps => {
  const scale = sourceSize / outSize;
  const indices: number[] = [];
  const weights: number[] = [];
  const offsets = new Int32Array(outSize + 1);
  const push = (source: number, weight: number) => {
    indices.push(source * stride);
    weights.push(shrinking ? f32(weight) : weight);
  };

  for (let d = 0; d < outSize; d += 1) {
    if (shrinking) {
      const fs1 = d * scale;
      const fs2 = fs1 + scale;
      const s2 = Math.min(Math.floor(fs2), sourceSize - 1);
      const s1 = Math.min(Math.ceil(fs1), s2);
      const cell = Math.min(scale, sourceSize - fs1);
      if (s1 - fs1 > AREA_TAP_EPSILON) {
        push(s1 - 1, (s1 - fs1) / cell);
      }
      for (let s = s1; s < s2; s += 1) {
        push(s, 1 / cell);
      }
      if (fs2 - s2 > AREA_TAP_EPSILON) {
        push(s2, Math.min(fs2 - s2, 1, cell) / cell);
      }
    } else {
      let s = Math.floor(d * scale);
      let f = d + 1 - (s + 1) / scale;
      f = f <= 0 ? 0 : f - Math.floor(f);
      if (s >= sourceSize - 1) {
        s = sourceSize - 1;
        f = 0;
      }
      push(s, 1 - f);
      if (f) {
        push(s + 1, f);
      }
    }
    offsets[d + 1] = indices.length;
  }
  return {
    index: Int32Array.from(indices),
    weight: shrinking ? Float32Array.from(weights) : Float64Array.from(weights),
    offsets,
  };
};

/**
 * `cv2.resize(src, (outWidth, outHeight), interpolation=cv2.INTER_AREA)` on interleaved `channels`.
 * A `Uint8Array` source gives rounded bytes and a `Float32Array` source floats, as OpenCV does. When
 * shrinking, OpenCV's `resizeArea_` keeps its weights and running sums in float32 for both, and so
 * does this: a fully opaque mask can come out a hair under 1, which the script's truncating blends see.
 */
export function resizeArea(
  src: Uint8Array,
  width: number,
  height: number,
  channels: number,
  outWidth: number,
  outHeight: number,
): Uint8Array<ArrayBuffer>;
export function resizeArea(
  src: Float32Array,
  width: number,
  height: number,
  channels: number,
  outWidth: number,
  outHeight: number,
): Float32Array<ArrayBuffer>;
export function resizeArea(
  src: Uint8Array | Float32Array,
  width: number,
  height: number,
  channels: number,
  outWidth: number,
  outHeight: number,
): Uint8Array<ArrayBuffer> | Float32Array<ArrayBuffer> {
  if (width === outWidth && height === outHeight) {
    if (src instanceof Uint8Array) {
      return src.slice();
    }
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 1) {
      // Adding +0 normalizes -0 to +0 to match the zero-initialized accumulation path.
      out[i] = 0 + src[i]!;
    }
    return out;
  }
  const shrinking = width >= outWidth && height >= outHeight;
  const xTaps = areaTaps(width, outWidth, shrinking, channels);
  const yTaps = areaTaps(height, outHeight, shrinking);
  const xIndex = xTaps.index;
  const xWeight = xTaps.weight;
  const xOffsets = xTaps.offsets;
  const yIndex = yTaps.index;
  const yWeight = yTaps.weight;
  const yOffsets = yTaps.offsets;
  const rowStride = outWidth * channels;
  const bytes = src instanceof Uint8Array;
  const size = outHeight * rowStride;

  if (shrinking) {
    // float32 maths when shrinking (resizeArea_<T, float>).
    const rowsSize = height * rowStride;
    const rows = getScratchF32(rowsSize);
    // In shrinking mode every output column's taps are contiguous source columns starting at xStart[x].
    const xStart = new Int32Array(outWidth);
    for (let x = 0; x < outWidth; x += 1) {
      xStart[x] = xIndex[xOffsets[x]!]!;
    }
    const height4 = height & ~3;

    if (channels === 3) {
      const srcRowStride = width * 3;
      for (let y = 0; y < height; y += 1) {
        const srcRow = y * srcRowStride;
        let dst = y * rowStride;
        for (let x = 0; x < outWidth; x += 1) {
          const tStart = xOffsets[x]!;
          const tEnd = xOffsets[x + 1]!;
          const count = tEnd - tStart;
          let from = srcRow + xStart[x]!;
          if (count === 3) {
            const w0 = xWeight[tStart]!;
            const w1 = xWeight[tStart + 1]!;
            const w2 = xWeight[tStart + 2]!;
            rows[dst] = f32(f32(src[from]! * w0) + f32(src[from + 3]! * w1)) + f32(src[from + 6]! * w2);
            rows[dst + 1] = f32(f32(src[from + 1]! * w0) + f32(src[from + 4]! * w1)) + f32(src[from + 7]! * w2);
            rows[dst + 2] = f32(f32(src[from + 2]! * w0) + f32(src[from + 5]! * w1)) + f32(src[from + 8]! * w2);
          } else if (count === 4) {
            const w0 = xWeight[tStart]!;
            const w1 = xWeight[tStart + 1]!;
            const w2 = xWeight[tStart + 2]!;
            const w3 = xWeight[tStart + 3]!;
            rows[dst] =
              f32(f32(f32(src[from]! * w0) + f32(src[from + 3]! * w1)) + f32(src[from + 6]! * w2)) +
              f32(src[from + 9]! * w3);
            rows[dst + 1] =
              f32(f32(f32(src[from + 1]! * w0) + f32(src[from + 4]! * w1)) + f32(src[from + 7]! * w2)) +
              f32(src[from + 10]! * w3);
            rows[dst + 2] =
              f32(f32(f32(src[from + 2]! * w0) + f32(src[from + 5]! * w1)) + f32(src[from + 8]! * w2)) +
              f32(src[from + 11]! * w3);
          } else if (count === 2) {
            const w0 = xWeight[tStart]!;
            const w1 = xWeight[tStart + 1]!;
            rows[dst] = f32(src[from]! * w0) + f32(src[from + 3]! * w1);
            rows[dst + 1] = f32(src[from + 1]! * w0) + f32(src[from + 4]! * w1);
            rows[dst + 2] = f32(src[from + 2]! * w0) + f32(src[from + 5]! * w1);
          } else {
            let s0 = 0;
            let s1 = 0;
            let s2 = 0;
            for (let t = tStart; t < tEnd; t += 1) {
              const weight = xWeight[t]!;
              s0 = f32(s0 + f32(src[from]! * weight));
              s1 = f32(s1 + f32(src[from + 1]! * weight));
              s2 = f32(s2 + f32(src[from + 2]! * weight));
              from += 3;
            }
            rows[dst] = s0;
            rows[dst + 1] = s1;
            rows[dst + 2] = s2;
          }
          dst += 3;
        }
      }
    } else if (channels === 1) {
      let y = 0;
      for (; y < height4; y += 4) {
        const sr0 = y * width;
        const sr1 = sr0 + width;
        const sr2 = sr1 + width;
        const sr3 = sr2 + width;
        const d0 = y * outWidth;
        const d1 = d0 + outWidth;
        const d2 = d1 + outWidth;
        const d3 = d2 + outWidth;
        for (let x = 0; x < outWidth; x += 1) {
          const tStart = xOffsets[x]!;
          const tEnd = xOffsets[x + 1]!;
          const col = xStart[x]!;
          let f0 = sr0 + col;
          let f1 = sr1 + col;
          let f2 = sr2 + col;
          let f3 = sr3 + col;
          let s0 = 0;
          let s1 = 0;
          let s2 = 0;
          let s3 = 0;
          for (let t = tStart; t < tEnd; t += 1) {
            const w = xWeight[t]!;
            s0 = f32(s0 + f32(src[f0]! * w));
            s1 = f32(s1 + f32(src[f1]! * w));
            s2 = f32(s2 + f32(src[f2]! * w));
            s3 = f32(s3 + f32(src[f3]! * w));
            f0 += 1;
            f1 += 1;
            f2 += 1;
            f3 += 1;
          }
          rows[d0 + x] = s0;
          rows[d1 + x] = s1;
          rows[d2 + x] = s2;
          rows[d3 + x] = s3;
        }
      }
      for (; y < height; y += 1) {
        const srcRow = y * width;
        const dstRow = y * outWidth;
        for (let x = 0; x < outWidth; x += 1) {
          const tStart = xOffsets[x]!;
          const tEnd = xOffsets[x + 1]!;
          let from = srcRow + xStart[x]!;
          let s0 = 0;
          for (let t = tStart; t < tEnd; t += 1) {
            s0 = f32(s0 + f32(src[from]! * xWeight[t]!));
            from += 1;
          }
          rows[dstRow + x] = s0;
        }
      }
    } else {
      rows.fill(0, 0, rowsSize);
      const srcRowStride = width * channels;
      for (let y = 0; y < height; y += 1) {
        const srcRow = y * srcRowStride;
        const dstRow = y * rowStride;
        for (let x = 0; x < outWidth; x += 1) {
          const to = dstRow + x * channels;
          const tStart = xOffsets[x]!;
          const tEnd = xOffsets[x + 1]!;
          for (let t = tStart; t < tEnd; t += 1) {
            const from = srcRow + xIndex[t]!;
            const weight = xWeight[t]!;
            for (let c = 0; c < channels; c += 1) {
              rows[to + c] = rows[to + c]! + f32(src[from + c]! * weight);
            }
          }
        }
      }
    }

    if (bytes) {
      const out = new Uint8Array(size);
      const acc = new Float32Array(rowStride);
      for (let y = 0; y < outHeight; y += 1) {
        acc.fill(0);
        const tStart = yOffsets[y]!;
        const tEnd = yOffsets[y + 1]!;
        for (let t = tStart; t < tEnd; t += 1) {
          const srcBase = yIndex[t]! * rowStride;
          const weight = yWeight[t]!;
          for (let i = 0; i < rowStride; i += 1) {
            acc[i] = acc[i]! + f32(rows[srcBase + i]! * weight);
          }
        }
        const outBase = y * rowStride;
        for (let i = 0; i < rowStride; i += 1) {
          out[outBase + i] = roundHalfEvenF32Byte(acc[i]!);
        }
      }
      return out;
    }

    const out = new Float32Array(size);
    for (let y = 0; y < outHeight; y += 1) {
      const outBase = y * rowStride;
      const tStart = yOffsets[y]!;
      const tEnd = yOffsets[y + 1]!;
      for (let t = tStart; t < tEnd; t += 1) {
        const srcBase = yIndex[t]! * rowStride;
        const weight = yWeight[t]!;
        for (let i = 0; i < rowStride; i += 1) {
          out[outBase + i] = out[outBase + i]! + f32(rows[srcBase + i]! * weight);
        }
      }
    }
    return out;
  }

  // The linear enlarge path stays in float64.
  const rowsSize = height * rowStride;
  const rows = getScratchF64(rowsSize);
  rows.fill(0, 0, rowsSize);
  const srcRowStride = width * channels;
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * srcRowStride;
    const dstRow = y * rowStride;
    for (let x = 0; x < outWidth; x += 1) {
      const to = dstRow + x * channels;
      const tStart = xOffsets[x]!;
      const tEnd = xOffsets[x + 1]!;
      for (let t = tStart; t < tEnd; t += 1) {
        const from = srcRow + xIndex[t]!;
        const weight = xWeight[t]!;
        for (let c = 0; c < channels; c += 1) {
          rows[to + c] = rows[to + c]! + src[from + c]! * weight;
        }
      }
    }
  }

  const acc = getScratchAccF64(rowStride);
  const out = bytes ? new Uint8Array(size) : new Float32Array(size);
  for (let y = 0; y < outHeight; y += 1) {
    acc.fill(0, 0, rowStride);
    const tStart = yOffsets[y]!;
    const tEnd = yOffsets[y + 1]!;
    for (let t = tStart; t < tEnd; t += 1) {
      const srcBase = yIndex[t]! * rowStride;
      const weight = yWeight[t]!;
      for (let i = 0; i < rowStride; i += 1) {
        acc[i] = acc[i]! + rows[srcBase + i]! * weight;
      }
    }
    const outBase = y * rowStride;
    if (bytes) {
      for (let i = 0; i < rowStride; i += 1) {
        out[outBase + i] = roundHalfEvenByte(acc[i]!);
      }
    } else {
      for (let i = 0; i < rowStride; i += 1) {
        out[outBase + i] = acc[i]!;
      }
    }
  }
  return out;
}
