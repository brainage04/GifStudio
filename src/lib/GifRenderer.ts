import type { FFmpeg, FFMessageLoadConfig, FileData } from '@ffmpeg/ffmpeg';

export type FfmpegClient = Pick<FFmpeg, 'deleteFile' | 'exec' | 'load' | 'readFile' | 'writeFile'>;

export interface GifRenderSource {
  name: string;
  data: FileData;
}

export interface GifRenderInput {
  id: number;
  base: GifRenderSource;
  overlay: GifRenderSource;
  filterGraph: string;
  loop?: number;
  extraFiles?: GifRenderSource[];
  inputArgs?: { base?: readonly string[]; overlay?: readonly string[] };
  outputArgs?: readonly string[];
  signal?: AbortSignal;
}

export interface FfmpegRun {
  files: readonly GifRenderSource[];
  args: readonly string[];
  output: string;
  signal?: AbortSignal;
}

const extensionOf = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? 'bin').toLowerCase();

export class GifRenderer {
  readonly #ffmpeg: FfmpegClient;
  readonly #loadConfig: FFMessageLoadConfig;
  #ready: Promise<boolean> | null = null;

  constructor(ffmpeg: FfmpegClient, loadConfig: FFMessageLoadConfig) {
    this.#ffmpeg = ffmpeg;
    this.#loadConfig = loadConfig;
  }

  async prepare() {
    await this.#ensureReady();
  }

  async render({
    id,
    base,
    overlay,
    filterGraph,
    loop = 0,
    extraFiles = [],
    inputArgs = {},
    outputArgs = [],
    signal,
  }: GifRenderInput) {
    const basePath = `base-${id}.${extensionOf(base.name)}`;
    const overlayPath = `overlay-${id}.${extensionOf(overlay.name)}`;
    const outputName = `rendered-${id}.gif`;
    return this.run({
      files: [{ name: basePath, data: base.data }, { name: overlayPath, data: overlay.data }, ...extraFiles],
      args: [
        ...(inputArgs.base ?? []),
        '-i',
        basePath,
        ...(inputArgs.overlay ?? []),
        '-i',
        overlayPath,
        '-filter_complex',
        filterGraph,
        '-loop',
        String(loop),
        ...outputArgs,
        outputName,
      ],
      output: outputName,
      signal,
    });
  }

  async run({ files, args, output, signal }: FfmpegRun) {
    await this.#ensureReady();

    try {
      for (const file of files) {
        // FFmpeg only checks abort while a call is pending, so check between calls too.
        signal?.throwIfAborted();
        await this.#ffmpeg.writeFile(file.name, file.data, { signal });
      }

      signal?.throwIfAborted();
      const exitCode = await this.#ffmpeg.exec([...args], undefined, { signal });
      if (exitCode !== 0) {
        throw new Error(`FFmpeg exited with code ${exitCode}.`);
      }

      signal?.throwIfAborted();
      const data = await this.#ffmpeg.readFile(output, undefined, { signal });
      // Rejected inputs can leave zero-byte output without rejecting, so check both.
      if (!data.length) {
        throw new Error(`FFmpeg wrote an empty ${extensionOf(output).toUpperCase()}.`);
      }
      return data;
    } finally {
      // Not aborted: worker runs cleanup after any in-flight command so nothing leaks.
      await Promise.allSettled(
        [...files.map((file) => file.name), output].map((path) => this.#ffmpeg.deleteFile(path)),
      );
    }
  }

  async decodes(id: number, source: GifRenderSource, signal?: AbortSignal) {
    await this.#ensureReady();

    const path = `probe-${id}.${extensionOf(source.name)}`;
    try {
      signal?.throwIfAborted();
      await this.#ffmpeg.writeFile(path, source.data, { signal });
      signal?.throwIfAborted();
      return (await this.#ffmpeg.exec(['-xerror', '-i', path, '-f', 'null', '-'], undefined, { signal })) === 0;
    } finally {
      await this.#ffmpeg.deleteFile(path).catch(() => false);
    }
  }

  async #ensureReady() {
    const loadPromise = this.#ready ?? this.#ffmpeg.load(this.#loadConfig);
    this.#ready = loadPromise;

    try {
      await loadPromise;
    } catch (error) {
      if (this.#ready === loadPromise) this.#ready = null;
      throw error;
    }
  }
}
