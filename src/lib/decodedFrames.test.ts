import { afterEach, describe, expect, it } from 'vitest';
import { decodeAnimationFrames, frameSequenceInput } from './decodedFrames';

const originalImageDecoder = globalThis.ImageDecoder;
const originalOffscreenCanvas = globalThis.OffscreenCanvas;

afterEach(() => {
  globalThis.ImageDecoder = originalImageDecoder;
  globalThis.OffscreenCanvas = originalOffscreenCanvas;
});

describe('frameSequenceInput', () => {
  it('keeps every frame delay at centisecond resolution and moves the last one to the GIF muxer', () => {
    const input = frameSequenceInput([
      { name: 'frame-0.png', durationMs: 100 },
      { name: 'frame-1.png', durationMs: 504 },
      { name: 'frame-2.png', durationMs: 250 },
    ]);

    expect(input.script).toBe(
      [
        'ffconcat version 1.0',
        "file 'frame-0.png'",
        'option framerate 100',
        'duration 0.10',
        "file 'frame-1.png'",
        'option framerate 100',
        'duration 0.50',
        "file 'frame-2.png'",
        'option framerate 100',
        'duration 0.25',
        '',
      ].join('\n'),
    );
    expect(input.inputArgs).toEqual(['-f', 'concat', '-safe', '0']);
    expect(input.outputArgs).toEqual(['-final_delay', '25']);
  });

  it('never rounds a delay down to zero', () => {
    const input = frameSequenceInput([{ name: 'frame-0.png', durationMs: 4 }]);

    expect(input.script).toContain('duration 0.01');
    expect(input.outputArgs).toEqual(['-final_delay', '1']);
  });

  it('rounds cumulative timing so constant-rate frames end at the right total duration', () => {
    // 30 frames at 1000/30 ms: per-frame rounding gives 3cs each (900ms total, ~10% fast).
    const frames = Array.from({ length: 30 }, (_, index) => ({
      name: `frame-${index}.png`,
      durationMs: 1000 / 30,
    }));
    const input = frameSequenceInput(frames);
    const durations = [...input.script.matchAll(/duration ([\d.]+)/g)].map((match) => Number(match[1]) * 100);

    expect(durations.slice(0, 6)).toEqual([3, 4, 3, 3, 4, 3]);
    expect(durations.reduce((total, delay) => total + delay, 0)).toBe(100);
    expect(input.outputArgs).toEqual(['-final_delay', String(durations.at(-1))]);
  });

  it('alternates 1cs and 2cs delays for 15ms frames instead of rounding every frame up', () => {
    const frames = Array.from({ length: 4 }, (_, index) => ({ name: `frame-${index}.png`, durationMs: 15 }));
    const input = frameSequenceInput(frames);
    const durations = [...input.script.matchAll(/duration ([\d.]+)/g)].map((match) => Number(match[1]) * 100);

    expect(durations).toEqual([2, 1, 2, 1]);
    expect(input.outputArgs).toEqual(['-final_delay', '1']);
  });

  it('treats non-finite durations as the minimum delay instead of emitting NaN or Infinity', () => {
    const input = frameSequenceInput([
      { name: 'frame-0.png', durationMs: Number.NaN },
      { name: 'frame-1.png', durationMs: Number.POSITIVE_INFINITY },
      { name: 'frame-2.png', durationMs: 100 },
    ]);

    expect(input.script).not.toContain('NaN');
    expect(input.script).not.toContain('Infinity');
    const durations = [...input.script.matchAll(/duration ([\d.]+)/g)].map((match) => Number(match[1]) * 100);
    expect(durations).toEqual([1, 1, 8]);
    expect(input.outputArgs).toEqual(['-final_delay', '8']);
  });

  it('escapes single quotes in frame names for the ffconcat script', () => {
    const input = frameSequenceInput([{ name: "a'b.png", durationMs: 100 }]);

    // Unescaped, FFmpeg's concat demuxer reads this as the file `ab.png` and fails to open it.
    expect(input.script).toContain(`file 'a'\\''b.png'`);
  });

  it('rejects frame names with newlines, which the line-based ffconcat script cannot represent', () => {
    expect(() => frameSequenceInput([{ name: 'a.png\nduration 99', durationMs: 100 }])).toThrow(RangeError);
    expect(() => frameSequenceInput([{ name: 'a.png\rduration 99', durationMs: 100 }])).toThrow(RangeError);
  });
});

describe('decodeAnimationFrames', () => {
  it('rejects immediately when given an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('cancelled', 'AbortError'));
    const file = new File([new Uint8Array([1, 2, 3])], 'anim.webp', { type: 'image/webp' });

    await expect(decodeAnimationFrames(file, controller.signal)).rejects.toThrow('cancelled');
  });

  it('closes the decoded VideoFrame even if drawImage throws', async () => {
    let openFrames = 0;
    let openDecoders = 0;

    class StubImageDecoder {
      readonly completed = Promise.resolve();
      readonly tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 2 } };
      static async isTypeSupported() {
        return true;
      }
      constructor() {
        openDecoders += 1;
      }
      async decode() {
        openFrames += 1;
        return {
          image: {
            displayWidth: 8,
            displayHeight: 8,
            codedWidth: 8,
            codedHeight: 8,
            duration: 50_000,
            close() {
              openFrames -= 1;
            },
          },
        };
      }
      close() {
        openDecoders -= 1;
      }
    }

    class ThrowingOffscreenCanvas {
      getContext() {
        return {
          clearRect() {},
          drawImage() {
            throw new Error('canvas failed');
          },
        };
      }
    }

    globalThis.ImageDecoder = StubImageDecoder as unknown as typeof ImageDecoder;
    globalThis.OffscreenCanvas = ThrowingOffscreenCanvas as unknown as typeof OffscreenCanvas;

    const file = new File([new Uint8Array([1, 2, 3])], 'anim.webp', { type: 'image/webp' });
    await expect(decodeAnimationFrames(file)).resolves.toBeNull();
    expect(openFrames).toBe(0);
    expect(openDecoders).toBe(0);
  });

  it('rejects with signal.reason when aborted during the final frame blob read', async () => {
    const controller = new AbortController();
    const reason = new DOMException('cancelled late', 'AbortError');
    let openFrames = 0;
    let openDecoders = 0;

    class SingleFrameDecoder {
      readonly completed = Promise.resolve();
      readonly tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 1 } };
      static async isTypeSupported() {
        return true;
      }
      constructor() {
        openDecoders += 1;
      }
      async decode() {
        openFrames += 1;
        return {
          image: {
            displayWidth: 8,
            displayHeight: 8,
            codedWidth: 8,
            codedHeight: 8,
            duration: 50_000,
            close() {
              openFrames -= 1;
            },
          },
        };
      }
      close() {
        openDecoders -= 1;
      }
    }

    class AbortingBlobCanvas {
      getContext() {
        return { clearRect() {}, drawImage() {} };
      }
      async convertToBlob() {
        return {
          async arrayBuffer() {
            controller.abort(reason);
            return new Uint8Array([137, 80, 78, 71]).buffer;
          },
        } as unknown as Blob;
      }
    }

    globalThis.ImageDecoder = SingleFrameDecoder as unknown as typeof ImageDecoder;
    globalThis.OffscreenCanvas = AbortingBlobCanvas as unknown as typeof OffscreenCanvas;

    const file = new File([new Uint8Array([1, 2, 3])], 'anim.webp', { type: 'image/webp' });
    await expect(decodeAnimationFrames(file, controller.signal)).rejects.toBe(reason);
    expect(openFrames).toBe(0);
    expect(openDecoders).toBe(0);
  });
});
