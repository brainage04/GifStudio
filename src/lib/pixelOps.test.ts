import { describe, expect, it } from 'vitest';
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

// Expected values come from OpenCV 4.13 (cv2.GaussianBlur / cv2.resize with INTER_AREA) on the same inputs.

const bitBytes = (array: Float32Array | Float64Array | Uint8Array) =>
  Array.from(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));

describe('roundHalfEven', () => {
  it('rounds halves to the even neighbour like Python and cvRound', () => {
    expect([0.5, 1.5, 2.5, -0.5, -1.5, 2.4999, 2.5001].map(roundHalfEven)).toEqual([0, 2, 2, 0, -2, 2, 3]);
  });
});

describe('gaussianBlur', () => {
  it('matches cv2.GaussianBlur(src, (0, 0), 0.7), reflecting at every edge', () => {
    const src = new Float32Array(6 * 7);
    src[0] = 1;
    src[2 * 7 + 3] = 0.5;
    src[5 * 7 + 6] = 0.25;
    const expected = [
      0.324725, 0.117139, 0.007457, 0.005515, 0.001976, 9.3e-5, 1e-6, 0.117058, 0.043177, 0.023076, 0.058552, 0.021101,
      0.000988, 1.2e-5, 0.005515, 0.004716, 0.058616, 0.162363, 0.058523, 0.002744, 4.2e-5, 4.5e-5, 0.001, 0.021095,
      0.058523, 0.021118, 0.001482, 0.001382, 1e-6, 4.6e-5, 0.000988, 0.002744, 0.001482, 0.010594, 0.029262, 0, 1e-6,
      1.2e-5, 4.2e-5, 0.001382, 0.029262, 0.081181,
    ];

    const blurred = Array.from(gaussianBlur(src, 7, 6, 0.7));

    blurred.forEach((value, i) => expect(value).toBeCloseTo(expected[i] ?? NaN, 5));

    // Tiny subnormal sigma^2 must not overflow reciprocal division to NaN.
    expect(Array.from(gaussianBlur(Float32Array.of(1), 1, 1, 1e-155))).toEqual([1]);

    // Exact IEEE-754 single-division kernel parity on sigma=3.5 (no extra reciprocal rounding).
    const pulse = new Float32Array(40);
    pulse[6] = Math.fround(0.99930721);
    pulse[7] = 0.546875;
    expect(gaussianBlur(pulse, 40, 1, 3.5)[20]).toBe(Math.fround(0.00010116234625456855));
  });

  it('matches gaussianBlurBinarySpans bit-for-bit on circles, edge-touching spans, squares and 1x1', () => {
    const cases: { width: number; height: number; sigma: number; build: () => [Int32Array, Int32Array] }[] = [
      {
        width: 48,
        height: 40,
        sigma: 2.2,
        build: () => {
          const starts = new Int32Array(40);
          const ends = new Int32Array(40);
          for (let y = 0; y < 40; y += 1) {
            const dy = (y - 20) / 14;
            if (dy * dy <= 1) {
              const half = Math.floor(Math.sqrt(1 - dy * dy) * 18);
              starts[y] = 24 - half;
              ends[y] = 24 + half + 1;
            }
          }
          return [starts, ends];
        },
      },
      {
        width: 30,
        height: 24,
        sigma: 1.5,
        build: () => {
          const starts = new Int32Array(24);
          const ends = new Int32Array(24);
          for (let y = 0; y < 24; y += 1) {
            starts[y] = y < 4 ? 0 : y < 20 ? 3 : 0;
            ends[y] = y < 4 ? 12 : y < 20 ? 30 : 0;
          }
          return [starts, ends];
        },
      },
      {
        width: 25,
        height: 25,
        sigma: 3,
        build: () => [new Int32Array(25), new Int32Array(25).fill(25)],
      },
      {
        width: 1,
        height: 1,
        sigma: 1.5,
        build: () => [Int32Array.of(0), Int32Array.of(1)],
      },
    ];

    for (const { width, height, sigma, build } of cases) {
      const [rowStarts, rowEnds] = build();
      const dense = new Float32Array(width * height);
      for (let y = 0; y < height; y += 1) {
        for (let x = rowStarts[y]!; x < rowEnds[y]!; x += 1) {
          dense[y * width + x] = 1;
        }
      }
      const expected = gaussianBlur(dense, width, height, sigma);
      const actual = gaussianBlurBinarySpans(width, height, sigma, rowStarts, rowEnds);
      expect(bitBytes(actual)).toEqual(bitBytes(expected));
    }
  });
});

describe('blurField and dilateField', () => {
  it('handles empty fields without allocating non-empty outputs', () => {
    expect(blurField(emptyField(), 2, 100, 100)).toEqual(emptyField());
    expect(dilateField(emptyField(), 5, 100, 100)).toEqual(emptyField());
  });

  it('matches blurring the full frame even when the field sits away from or against frame borders', () => {
    const frameWidth = 64;
    const frameHeight = 48;
    const fields: Field[] = [
      { x: 20, y: 15, width: 12, height: 10, data: Float32Array.from({ length: 120 }, (_, i) => (i % 7) / 6) },
      { x: 0, y: 0, width: 10, height: 8, data: Float32Array.from({ length: 80 }, (_, i) => (i % 5) / 4) },
      { x: 54, y: 40, width: 10, height: 8, data: Float32Array.from({ length: 80 }, (_, i) => (i % 3) / 2) },
    ];
    for (const field of fields) {
      const full = new Float32Array(frameWidth * frameHeight);
      for (let row = 0; row < field.height; row += 1) {
        for (let col = 0; col < field.width; col += 1) {
          full[(field.y + row) * frameWidth + field.x + col] = field.data[row * field.width + col]!;
        }
      }
      const fullBlurred = gaussianBlur(full, frameWidth, frameHeight, 1.5);
      const cropped = blurField(field, 1.5, frameWidth, frameHeight);
      for (let y = 0; y < frameHeight; y += 1) {
        for (let x = 0; x < frameWidth; x += 1) {
          const inside =
            x >= cropped.x && x < cropped.x + cropped.width && y >= cropped.y && y < cropped.y + cropped.height;
          const actual = inside ? cropped.data[(y - cropped.y) * cropped.width + (x - cropped.x)]! : 0;
          expect(actual).toBe(fullBlurred[y * frameWidth + x]);
        }
      }
    }
  });
});

describe('resizeArea', () => {
  const image = Uint8Array.from({ length: 5 * 7 * 3 }, (_, i) => (i * 7) % 256);

  it('matches cv2.resize INTER_AREA when shrinking by a non-integer factor', () => {
    expect(Array.from(resizeArea(image, 7, 5, 3, 3, 2))).toEqual([
      81, 88, 95, 129, 136, 143, 134, 97, 104, 127, 134, 141, 146, 153, 116, 121, 128, 135,
    ]);
  });

  it('matches cv2.resize INTER_AREA when growing, which OpenCV does with linear taps', () => {
    const ramp = Float32Array.from({ length: 25 }, (_, i) => i / 24);
    const expected = [
      0, 0.025, 0.05, 0.083333, 0.116667, 0.141667, 0.166667, 0.125, 0.15, 0.175, 0.208333, 0.241667, 0.266667,
      0.291667, 0.25, 0.275, 0.3, 0.333333, 0.366667, 0.391667, 0.416667, 0.416667, 0.441667, 0.466667, 0.5, 0.533333,
      0.558333, 0.583333, 0.583333, 0.608333, 0.633333, 0.666667, 0.7, 0.725, 0.75, 0.708333, 0.733333, 0.758333,
      0.791667, 0.825, 0.85, 0.875, 0.833333, 0.858333, 0.883333, 0.916667, 0.95, 0.975, 1,
    ];

    const grown = Array.from(resizeArea(ramp, 5, 5, 1, 7, 7));

    grown.forEach((value, i) => expect(value).toBeCloseTo(expected[i] ?? NaN, 5));
  });

  it('returns an independent copy on identity resize and stays clean across scratch-buffer reuse', () => {
    const same = resizeArea(image, 7, 5, 3, 7, 5);
    expect(same).not.toBe(image);
    expect(Array.from(same)).toEqual(Array.from(image));

    // Identity Float32 resize normalizes -0 to +0 like the accumulation path.
    expect(Object.is(resizeArea(Float32Array.of(-0), 1, 1, 1, 1, 1)[0], 0)).toBe(true);

    // Run a larger resize first so the shared scratch buffer holds non-zero values before the smaller call.
    const big = Uint8Array.from({ length: 40 * 40 * 3 }, (_, i) => (i * 19 + 5) & 255);
    resizeArea(big, 40, 40, 3, 13, 13);
    const rounded = new Uint8Array([0, 1, 0, 1, 2, 1, 2, 1, 254, 255, 254, 255, 255, 255, 255, 255]);
    expect(Array.from(resizeArea(rounded, 4, 4, 1, 2, 2))).toEqual([1, 1, 255, 255]);

    // Exact 2x2 averages landing on halves (0.5 -> 0, 1.5 -> 2, 254.5 -> 254, 255 -> 255).
    const exactHalves = new Uint8Array([0, 1, 1, 2, 0, 1, 1, 2, 254, 255, 255, 255, 254, 255, 255, 255]);
    expect(Array.from(resizeArea(exactHalves, 4, 4, 1, 2, 2))).toEqual([0, 2, 254, 255]);
  });
});
