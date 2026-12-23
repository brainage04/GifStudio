export interface DecodedFrame {
  data: Uint8Array;
  durationMs: number;
}

export interface DecodedAnimation {
  frames: DecodedFrame[];
  totalFrames: number;
}

export const MAX_DECODED_FRAMES = 240;
const FALLBACK_DURATION_MS = 100;
export const MIN_DURATION_MS = 20;

export const frameSequenceInput = (frames: readonly { name: string; durationMs: number }[]) => {
  const lines = ['ffconcat version 1.0'];
  const centiseconds: number[] = [];
  let cumulativeMs = 0;
  let allocatedCentiseconds = 0;
  for (const { name, durationMs } of frames) {
    if (/[\r\n]/.test(name)) {
      throw new RangeError(`Frame name cannot contain a newline: ${name}`);
    }
    // Round the cumulative timestamp, not each frame, or constant-rate sources drift:
    // 33.33ms frames would each become 3cs and play ~10% fast. Non-finite durations
    // count as zero elapsed time and fall through to the 1cs minimum below.
    cumulativeMs += Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
    const centisecondsForFrame = Math.max(Math.round(cumulativeMs / 10) - allocatedCentiseconds, 1);
    allocatedCentiseconds += centisecondsForFrame;
    centiseconds.push(centisecondsForFrame);
    // Concat image inputs default to 25 fps (40ms rounding), so force 100 fps to match GIF centiseconds.
    // Close, escaped quote, reopen: the quoting the concat demuxer accepts for a literal '.
    lines.push(
      `file '${name.replaceAll("'", "'\\''")}'`,
      'option framerate 100',
      `duration ${(centisecondsForFrame / 100).toFixed(2)}`,
    );
  }

  return {
    script: `${lines.join('\n')}\n`,
    inputArgs: ['-f', 'concat', '-safe', '0'],
    outputArgs: ['-final_delay', String(centiseconds.at(-1) ?? 1)],
  };
};

export const decodeAnimationFrames = async (file: File, signal?: AbortSignal): Promise<DecodedAnimation | null> => {
  signal?.throwIfAborted();
  if (typeof ImageDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  if (!(await ImageDecoder.isTypeSupported(file.type))) {
    signal?.throwIfAborted();
    return null;
  }
  signal?.throwIfAborted();

  const data = await file.arrayBuffer();
  signal?.throwIfAborted();
  const decoder = new ImageDecoder({ data, type: file.type });
  try {
    signal?.throwIfAborted();
    await decoder.completed;
    await decoder.tracks.ready;
    signal?.throwIfAborted();
    const totalFrames = decoder.tracks.selectedTrack?.frameCount ?? 0;
    const frameCount = Math.min(totalFrames, MAX_DECODED_FRAMES);
    if (!frameCount) {
      return null;
    }

    const first = await decoder.decode({ frameIndex: 0 });
    let frame: { image: VideoFrame } | null = first;
    try {
      signal?.throwIfAborted();
      const width = first.image.displayWidth || first.image.codedWidth;
      const height = first.image.displayHeight || first.image.codedHeight;
      if (!width || !height) {
        return null;
      }

      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) {
        return null;
      }

      const frames: DecodedFrame[] = [];
      for (let index = 0; index < frameCount; index += 1) {
        if (index > 0) {
          signal?.throwIfAborted();
          frame = await decoder.decode({ frameIndex: index });
        }
        const current = frame;
        if (!current) {
          return null;
        }
        let durationMs: number;
        try {
          signal?.throwIfAborted();
          context.clearRect(0, 0, width, height);
          context.drawImage(current.image, 0, 0, width, height);
          durationMs = (current.image.duration ?? 0) / 1000;
        } finally {
          current.image.close();
          frame = null;
        }
        const blob = await canvas.convertToBlob({ type: 'image/png' });
        signal?.throwIfAborted();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        signal?.throwIfAborted();
        frames.push({
          data: bytes,
          durationMs: Math.max(durationMs || FALLBACK_DURATION_MS, MIN_DURATION_MS),
        });
      }

      return { frames, totalFrames };
    } finally {
      frame?.image.close();
    }
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    decoder.close();
  }
};
