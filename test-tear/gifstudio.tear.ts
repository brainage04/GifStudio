import { assert, choice, expect, host, test, type Choice } from '@anomaly/tear/mbt';
import {
  moveBoxInside,
  resizeBox,
  resizeDirections,
  type Box,
  type ResizeDirection,
  type SizeLimits,
} from '../src/lib/boxGeometry';
import { GifRenderer, type FfmpegClient } from '../src/lib/GifRenderer';
import {
  decodeAnimationFrames,
  frameSequenceInput,
  MAX_DECODED_FRAMES,
  MIN_DURATION_MS,
} from '../src/lib/decodedFrames';

const EPS = 1e-6;
const SPACE = { width: 200, height: 160 };
const LIMITS: SizeLimits = { minWidth: 20, minHeight: 20, maxWidth: 180, maxHeight: 150 };

type BoxAction =
  | { op: 'move'; dx: number; dy: number }
  | { op: 'resize'; dir: ResizeDirection; dx: number; dy: number }
  | { op: 'aspect'; value: number | null };

interface BoxSnapshot {
  prev: Box;
  box: Box;
  aspect: number | null;
  lastAction: BoxAction | null;
}

class BoxHost {
  box: Box = { x: 40, y: 30, width: 80, height: 60 };
  prev: Box = { x: 40, y: 30, width: 80, height: 60 };
  aspect: number | null = null;
  lastAction: BoxAction | null = null;
  readonly plant: boolean;

  constructor(plant: boolean) {
    this.plant = plant;
  }

  apply(action: BoxAction): BoxSnapshot {
    this.prev = { ...this.box };
    this.lastAction = action;
    if (action.op === 'aspect') {
      this.aspect = action.value;
    } else if (action.op === 'move') {
      this.box = moveBoxInside(this.box, action.dx, action.dy, SPACE);
      if (this.plant && action.dx > 0) {
        this.box = { ...this.box, x: this.box.x + 50 };
      }
    } else {
      this.box = resizeBox(this.box, action.dir, action.dx, action.dy, {
        limits: LIMITS,
        contain: SPACE,
        aspect: this.aspect,
      });
    }
    return this.snapshot();
  }

  snapshot(): BoxSnapshot {
    return {
      prev: { ...this.prev },
      box: { ...this.box },
      aspect: this.aspect,
      lastAction: this.lastAction,
    };
  }
}

const boxHost = host<BoxHost, BoxAction, BoxSnapshot, BoxSnapshot>({
  open(ctx) {
    return new BoxHost(ctx.bug === 'move-escapes-space');
  },
  act(h, action) {
    return h.apply(action);
  },
  observe(h) {
    return h.snapshot();
  },
});

export const boxGeometrySuite = test<BoxAction, undefined, { editor: typeof boxHost }>({
  id: 'gifstudio-box-geometry',
  bug: 'move-escapes-space',
  maxSteps: 20,
  hosts: { editor: boxHost },
  choices(): Choice<BoxAction>[] {
    const actions: Choice<BoxAction>[] = [];
    for (const aspect of [null, 1, 2, 4, 0.25]) {
      actions.push(choice<BoxAction>({ op: 'aspect', value: aspect }));
    }
    for (const [dx, dy] of [
      [-120, -90],
      [150, 120],
      [40, -30],
      [-50, 70],
    ] as const) {
      actions.push(choice<BoxAction>({ op: 'move', dx, dy }));
    }
    for (const dir of resizeDirections) {
      for (const [dx, dy] of [
        [-100, -100],
        [100, 100],
        [80, -80],
        [-80, 80],
      ] as const) {
        actions.push(choice<BoxAction>({ op: 'resize', dir, dx, dy }));
      }
    }
    return actions;
  },
  act(w, action) {
    w.hosts.editor.send(action);
  },
  check(w) {
    const snap = w.snapshots.editor;
    const { box, prev, lastAction } = snap;
    assert(
      Number.isFinite(box.x) &&
        Number.isFinite(box.y) &&
        Number.isFinite(box.width) &&
        Number.isFinite(box.height),
      'box-coordinates-must-be-finite',
    );
    assert(box.x >= -EPS, 'box-left-within-space');
    assert(box.y >= -EPS, 'box-top-within-space');
    assert(box.x + box.width <= SPACE.width + EPS, 'box-right-within-space');
    assert(box.y + box.height <= SPACE.height + EPS, 'box-bottom-within-space');
    assert(box.width <= LIMITS.maxWidth + EPS, 'box-width-within-max-limit');
    assert(box.height <= LIMITS.maxHeight + EPS, 'box-height-within-max-limit');
    assert(box.width >= LIMITS.minWidth - EPS, 'box-width-at-least-min-limit');
    assert(box.height >= LIMITS.minHeight - EPS, 'box-height-at-least-min-limit');

    if (lastAction?.op === 'resize') {
      const dir = lastAction.dir;
      if (dir.includes('e')) {
        assert(Math.abs(box.x - prev.x) <= EPS, 'east-resize-anchors-left');
      }
      if (dir.includes('w')) {
        assert(Math.abs(box.x + box.width - (prev.x + prev.width)) <= EPS, 'west-resize-anchors-right');
      }
      if (dir.includes('s')) {
        assert(Math.abs(box.y - prev.y) <= EPS, 'south-resize-anchors-top');
      }
      if (dir.includes('n')) {
        assert(Math.abs(box.y + box.height - (prev.y + prev.height)) <= EPS, 'north-resize-anchors-bottom');
      }
    }
  },
});

type RenderAction =
  | { op: 'prepare' }
  | { op: 'armLoadFail' }
  | {
      op: 'render';
      mode: 'ok' | 'nonzero' | 'empty' | 'writeFail' | 'execFail' | 'readFail' | 'abortBefore' | 'abortWrite' | 'abortExec';
      withExtra: boolean;
    }
  | { op: 'decodes'; mode: 'ok' | 'fail' | 'abortBefore' };

interface RenderReply {
  op: RenderAction['op'];
  ok: boolean;
  errorName: string | null;
  decoded: boolean | null;
  outputId: number | null;
  expectedId: number | null;
  mode: string;
  loadFailed: boolean;
  reachedStage: 'none' | 'write' | 'exec';
}

interface RenderSnapshot {
  memfsFiles: string[];
  loadAttempts: number;
  loadSuccesses: number;
  pendingLoadFail: boolean;
}

class MemfsRendererHost {
  readonly memfs = new Map<string, Uint8Array>();
  readonly plant: boolean;
  readonly renderer: GifRenderer;
  loadAttempts = 0;
  loadSuccesses = 0;
  pendingLoadFail = false;
  nextId = 1;
  readonly activeJobs = new Map<
    number,
    { mode: string; controller: AbortController; reachedStage: 'none' | 'write' | 'exec' }
  >();

  constructor(plant: boolean) {
    this.plant = plant;
    const client: FfmpegClient = {
      load: async () => {
        this.loadAttempts += 1;
        await Promise.resolve();
        if (this.pendingLoadFail) {
          this.pendingLoadFail = false;
          throw new Error('simulated wasm load failure');
        }
        this.loadSuccesses += 1;
        return true;
      },
      writeFile: async (path, data, opts) => {
        opts?.signal?.throwIfAborted();
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
        const idMatch = /-(\d+)\./.exec(path);
        const job = idMatch ? this.activeJobs.get(Number(idMatch[1])) : undefined;
        if (job && path.startsWith('overlay-')) {
          if (job.mode === 'writeFail') {
            throw new Error('simulated writeFile failure');
          }
          if (job.mode === 'abortWrite') {
            job.reachedStage = 'write';
            job.controller.abort(new DOMException('mid-write abort', 'AbortError'));
            opts?.signal?.throwIfAborted();
          }
        }
        this.memfs.set(path, bytes);
        return true;
      },
      exec: async (args, _timeout, opts) => {
        opts?.signal?.throwIfAborted();
        const output = args.at(-1) ?? '';
        const idMatch = /(?:rendered|probe)-(\d+)\./.exec(args.join(' '));
        const id = idMatch ? Number(idMatch[1]) : 0;
        const job = this.activeJobs.get(id);
        if (job?.mode === 'abortExec') {
          job.reachedStage = 'exec';
          job.controller.abort(new DOMException('mid-exec abort', 'AbortError'));
          opts?.signal?.throwIfAborted();
        }
        if (job?.mode === 'execFail') {
          throw new Error('simulated exec crash');
        }
        if (job?.mode === 'nonzero') {
          if (output.startsWith('rendered-')) {
            this.memfs.set(output, new Uint8Array());
          }
          return 1;
        }
        if (job?.mode === 'fail') {
          return 1;
        }
        if (output.startsWith('rendered-')) {
          this.memfs.set(output, job?.mode === 'empty' ? new Uint8Array() : new Uint8Array([71, 73, 70, id & 0xff]));
        }
        return 0;
      },
      readFile: async (path, _encoding, opts) => {
        opts?.signal?.throwIfAborted();
        const idMatch = /rendered-(\d+)\./.exec(path);
        const job = idMatch ? this.activeJobs.get(Number(idMatch[1])) : undefined;
        if (job?.mode === 'readFail') {
          throw new Error('simulated readFile failure');
        }
        const bytes = this.memfs.get(path);
        if (!bytes) throw new Error(`missing output ${path}`);
        return bytes;
      },
      deleteFile: async (path) => {
        if (this.plant && path.startsWith('extra-')) {
          return true;
        }
        this.memfs.delete(path);
        return true;
      },
    };
    this.renderer = new GifRenderer(client, { coreURL: '/core.js', wasmURL: '/core.wasm' });
  }

  async runOne(action: RenderAction): Promise<RenderReply> {
    if (action.op === 'armLoadFail') {
      if (this.loadSuccesses === 0) {
        this.pendingLoadFail = true;
      }
      return {
        op: 'armLoadFail',
        ok: true,
        errorName: null,
        decoded: null,
        outputId: null,
        expectedId: null,
        mode: 'arm',
        loadFailed: false,
        reachedStage: 'none',
      };
    }
    if (action.op === 'prepare') {
      const armedBefore = this.pendingLoadFail;
      try {
        await this.renderer.prepare();
        return {
          op: 'prepare',
          ok: true,
          errorName: null,
          decoded: null,
          outputId: null,
          expectedId: null,
          mode: 'prepare',
          loadFailed: false,
          reachedStage: 'none',
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          op: 'prepare',
          ok: false,
          errorName: err instanceof Error ? err.name : 'Error',
          decoded: null,
          outputId: null,
          expectedId: null,
          mode: 'prepare',
          loadFailed: armedBefore || message.includes('simulated wasm load failure'),
          reachedStage: 'none',
        };
      }
    }
    const id = this.nextId++;
    const ac = new AbortController();
    const job = { mode: action.mode, controller: ac, reachedStage: 'none' as 'none' | 'write' | 'exec' };
    this.activeJobs.set(id, job);
    if (action.mode === 'abortBefore') {
      ac.abort(new DOMException('aborted', 'AbortError'));
    }
    const armedBefore = this.pendingLoadFail;
    try {
      if (action.op === 'decodes') {
        const decoded = await this.renderer.decodes(
          id,
          { name: 'clip.webp', data: new Uint8Array([1, 2]) },
          ac.signal,
        );
        return {
          op: 'decodes',
          ok: true,
          errorName: null,
          decoded,
          outputId: null,
          expectedId: id,
          mode: action.mode,
          loadFailed: false,
          reachedStage: job.reachedStage,
        };
      }
      const extraFiles = action.withExtra
        ? [
            { name: `extra-${id}-0.png`, data: new Uint8Array([137, 80]) },
            { name: `extra-${id}-list.txt`, data: new Uint8Array([102, 102]) },
          ]
        : [];
      const out = await this.renderer.render({
        id,
        base: { name: 'base.GIF', data: new Uint8Array([1, 2, 3]) },
        overlay: { name: 'pic.PNG', data: new Uint8Array([4, 5]) },
        filterGraph: '[0:v][1:v]overlay=0:0',
        extraFiles,
        signal: ac.signal,
      });
      const bytes = typeof out === 'string' ? new TextEncoder().encode(out) : out;
      return {
        op: 'render',
        ok: true,
        errorName: null,
        decoded: null,
        outputId: bytes[3] ?? null,
        expectedId: id & 0xff,
        mode: action.mode,
        loadFailed: false,
        reachedStage: job.reachedStage,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        op: action.op,
        ok: false,
        errorName: err instanceof Error ? err.name : 'Error',
        decoded: null,
        outputId: null,
        expectedId: id & 0xff,
        mode: action.mode,
        loadFailed: armedBefore && message.includes('simulated wasm load failure'),
        reachedStage: job.reachedStage,
      };
    } finally {
      this.activeJobs.delete(id);
    }
  }

  async runRound(actions: readonly RenderAction[]): Promise<RenderReply[]> {
    if (actions.some((action) => action.op === 'armLoadFail')) {
      const replies: RenderReply[] = [];
      for (const action of actions) {
        replies.push(await this.runOne(action));
      }
      return replies;
    }
    return Promise.all(actions.map((action) => this.runOne(action)));
  }

  snapshot(): RenderSnapshot {
    return {
      memfsFiles: [...this.memfs.keys()].sort(),
      loadAttempts: this.loadAttempts,
      loadSuccesses: this.loadSuccesses,
      pendingLoadFail: this.pendingLoadFail,
    };
  }
}

const rendererHost = host<MemfsRendererHost, RenderAction, RenderReply, RenderSnapshot>({
  open(ctx) {
    return new MemfsRendererHost(ctx.bug === 'leak-extra-files');
  },
  act(h, action) {
    return h.runOne(action);
  },
  round(h, actions) {
    return h.runRound(actions);
  },
  observe(h) {
    return h.snapshot();
  },
});

interface RendererModel {
  loaded: boolean;
  loadFailArmed: boolean;
  roundSawLoadFail: boolean;
  lastStep: number;
}

export const gifRendererSuite = test<RenderAction, RendererModel, { renderer: typeof rendererHost }>({
  id: 'gifstudio-renderer-memfs',
  bug: 'leak-extra-files',
  maxSteps: 18,
  concurrency: 2,
  hosts: { renderer: rendererHost },
  state: () => ({ loaded: false, loadFailArmed: false, roundSawLoadFail: false, lastStep: -1 }),
  choices(): Choice<RenderAction>[] {
    return [
      choice<RenderAction>({ op: 'armLoadFail' }),
      choice<RenderAction>({ op: 'prepare' }),
      choice<RenderAction>({ op: 'render', mode: 'ok', withExtra: false }),
      choice<RenderAction>({ op: 'render', mode: 'ok', withExtra: true }),
      choice<RenderAction>({ op: 'render', mode: 'nonzero', withExtra: true }),
      choice<RenderAction>({ op: 'render', mode: 'empty', withExtra: false }),
      choice<RenderAction>({ op: 'render', mode: 'writeFail', withExtra: true }),
      choice<RenderAction>({ op: 'render', mode: 'execFail', withExtra: true }),
      choice<RenderAction>({ op: 'render', mode: 'readFail', withExtra: false }),
      choice<RenderAction>({ op: 'render', mode: 'abortBefore', withExtra: true }),
      choice<RenderAction>({ op: 'render', mode: 'abortWrite', withExtra: true }),
      choice<RenderAction>({ op: 'render', mode: 'abortExec', withExtra: true }),
      choice<RenderAction>({ op: 'decodes', mode: 'ok' }),
      choice<RenderAction>({ op: 'decodes', mode: 'fail' }),
      choice<RenderAction>({ op: 'decodes', mode: 'abortBefore' }),
    ];
  },
  act(w, action) {
    w.hosts.renderer.send(action);
  },
  reply(w, sent, rawReply) {
    if (w.state.lastStep !== w.step) {
      w.state.lastStep = w.step;
      w.state.roundSawLoadFail = false;
    }
    const reply = rawReply as RenderReply;
    const sentAction = (sent as { action: RenderAction }).action;
    expect(reply.op, 'reply-op-matches-sent-action').toEqual(sentAction.op);
    if (reply.op === 'armLoadFail') {
      if (!w.state.loaded) w.state.loadFailArmed = true;
      return;
    }
    const expectLoadFail = !w.state.loaded && (w.state.loadFailArmed || w.state.roundSawLoadFail);
    if (expectLoadFail) {
      assert(!reply.ok && reply.loadFailed, 'armed-load-failure-rejects-awaiters');
      w.state.loadFailArmed = false;
      w.state.roundSawLoadFail = true;
      return;
    }
    w.state.loaded = true;
    if (reply.op === 'prepare') {
      assert(reply.ok, 'fault-free-prepare-must-succeed');
      return;
    }
    if (reply.op === 'decodes') {
      if (reply.mode === 'abortBefore') {
        assert(!reply.ok && reply.errorName === 'AbortError', 'aborted-decodes-must-reject');
      } else {
        assert(reply.ok, 'decodes-must-resolve');
        expect(reply.decoded, 'decodes-boolean-matches-exit-code').toEqual(reply.mode === 'ok');
      }
      return;
    }
    if (reply.mode === 'ok') {
      assert(reply.ok, 'fault-free-render-must-succeed');
      expect(reply.outputId, 'render-output-matches-id').toEqual(reply.expectedId);
    } else if (reply.mode === 'abortWrite') {
      assert(!reply.ok && reply.errorName === 'AbortError', 'mid-write-abort-must-reject');
      expect(reply.reachedStage, 'mid-write-abort-reached-writeFile').toEqual('write');
    } else if (reply.mode === 'abortExec') {
      assert(!reply.ok && reply.errorName === 'AbortError', 'mid-exec-abort-must-reject');
      expect(reply.reachedStage, 'mid-exec-abort-reached-exec').toEqual('exec');
    } else if (reply.mode === 'abortBefore') {
      assert(!reply.ok && reply.errorName === 'AbortError', 'pre-aborted-render-must-reject');
    } else {
      assert(!reply.ok, 'faulted-render-must-reject');
    }
  },
  check(w) {
    const snap = w.snapshots.renderer;
    expect(snap.memfsFiles, 'memfs-must-have-zero-leaked-files').toEqual([]);
    assert(snap.loadSuccesses <= 1, 'ffmpeg-load-succeeds-at-most-once');
    expect(snap.loadSuccesses === 1, 'renderer-loaded-state-matches-model').toEqual(w.state.loaded);
  },
});

type DecodeAction = {
  op: 'decode';
  frameCount: number;
  durationUs: number;
  abortMode: 'none' | 'before' | 'mid' | 'lateBlob';
  drawFail: boolean;
  supported: boolean;
};

interface DecodeSnapshot {
  openDecoders: number;
  openFrames: number;
  lastAction: DecodeAction | null;
  lastResult: {
    threw: boolean;
    errorName: string | null;
    aborted: boolean;
    returnedNull: boolean;
    frameCount: number;
    totalFrames: number;
    minDurationMs: number;
    seqValid: boolean;
  } | null;
}

class DecodeHost {
  openDecoders = 0;
  openFrames = 0;
  lastAction: DecodeAction | null = null;
  lastResult: DecodeSnapshot['lastResult'] = null;
  readonly plant: boolean;

  constructor(plant: boolean) {
    this.plant = plant;
  }

  async run(action: DecodeAction): Promise<DecodeSnapshot> {
    this.lastAction = action;
    const host = this;
    const ac = new AbortController();
    if (action.abortMode === 'before') {
      ac.abort(new DOMException('already aborted', 'AbortError'));
    }

    const origDecoder: unknown = Reflect.get(globalThis, 'ImageDecoder');
    const origCanvas: unknown = Reflect.get(globalThis, 'OffscreenCanvas');

    class FakeImageDecoder {
      readonly tracks = {
        ready: Promise.resolve(),
        selectedTrack: { frameCount: action.frameCount },
      };
      readonly completed = Promise.resolve();
      closed = false;

      static async isTypeSupported() {
        return action.supported;
      }

      constructor() {
        host.openDecoders += 1;
      }

      async decode({ frameIndex }: { frameIndex: number }) {
        if (action.abortMode === 'mid' && frameIndex === 1) {
          ac.abort(new DOMException('mid-decode abort', 'AbortError'));
        }
        host.openFrames += 1;
        let closed = false;
        return {
          image: {
            displayWidth: 8,
            displayHeight: 8,
            codedWidth: 8,
            codedHeight: 8,
            duration: action.durationUs,
            close() {
              if (!closed) {
                closed = true;
                if (!host.plant) {
                  host.openFrames -= 1;
                }
              }
            },
          },
        };
      }

      close() {
        if (!this.closed) {
          this.closed = true;
          host.openDecoders -= 1;
        }
      }
    }

    let converted = 0;
    const capped = Math.min(action.frameCount, MAX_DECODED_FRAMES);
    class FakeOffscreenCanvas {
      getContext() {
        return {
          clearRect() {},
          drawImage() {
            if (action.drawFail) {
              throw new Error('simulated drawImage failure');
            }
          },
        };
      }
      async convertToBlob() {
        converted += 1;
        const isLast = converted === capped;
        return {
          async arrayBuffer() {
            if (action.abortMode === 'lateBlob' && isLast) {
              ac.abort(new DOMException('late blob abort', 'AbortError'));
            }
            return new Uint8Array([137, 80, 78, 71]).buffer;
          },
        };
      }
    }

    Reflect.set(globalThis, 'ImageDecoder', FakeImageDecoder);
    Reflect.set(globalThis, 'OffscreenCanvas', FakeOffscreenCanvas);

    try {
      const file = new File([new Uint8Array([1, 2, 3])], 'anim.webp', { type: 'image/webp' });
      let threw = false;
      let errorName: string | null = null;
      let decoded = null;
      try {
        decoded = await decodeAnimationFrames(file, ac.signal);
      } catch (err) {
        threw = true;
        errorName = err instanceof Error ? err.name : 'Error';
      }
      let seqValid = true;
      if (decoded) {
        const seq = frameSequenceInput(decoded.frames.map((f, i) => ({ name: `f-${i}.png`, durationMs: f.durationMs })));
        const finalDelay = Number(seq.outputArgs[1]);
        seqValid = seq.script.startsWith('ffconcat version 1.0\n') && finalDelay >= 1;
      }
      this.lastResult = {
        threw,
        errorName,
        aborted: ac.signal.aborted,
        returnedNull: decoded === null,
        frameCount: decoded?.frames.length ?? 0,
        totalFrames: decoded?.totalFrames ?? 0,
        minDurationMs: decoded ? Math.min(...decoded.frames.map((f) => f.durationMs)) : 0,
        seqValid,
      };
      return this.snapshot();
    } finally {
      Reflect.set(globalThis, 'ImageDecoder', origDecoder);
      Reflect.set(globalThis, 'OffscreenCanvas', origCanvas);
    }
  }

  snapshot(): DecodeSnapshot {
    return {
      openDecoders: this.openDecoders,
      openFrames: this.openFrames,
      lastAction: this.lastAction,
      lastResult: this.lastResult,
    };
  }
}

const decodeHost = host<DecodeHost, DecodeAction, DecodeSnapshot, DecodeSnapshot>({
  open(ctx) {
    return new DecodeHost(ctx.bug === 'leak-video-frame');
  },
  act(h, action) {
    return h.run(action);
  },
  observe(h) {
    return h.snapshot();
  },
});

export const decodedFramesSuite = test<DecodeAction, undefined, { decoder: typeof decodeHost }>({
  id: 'gifstudio-decoded-frames',
  bug: 'leak-video-frame',
  maxSteps: 12,
  hosts: { decoder: decodeHost },
  choices(): Choice<DecodeAction>[] {
    const out: Choice<DecodeAction>[] = [];
    for (const frameCount of [0, 1, 3, MAX_DECODED_FRAMES + 5]) {
      for (const abortMode of ['none', 'before', 'mid', 'lateBlob'] as const) {
        out.push(
          choice<DecodeAction>({
            op: 'decode',
            frameCount,
            durationUs: 50_000,
            abortMode,
            drawFail: false,
            supported: true,
          }),
        );
      }
    }
    out.push(choice<DecodeAction>({ op: 'decode', frameCount: 2, durationUs: 0, abortMode: 'none', drawFail: false, supported: true }));
    out.push(choice<DecodeAction>({ op: 'decode', frameCount: 2, durationUs: 5_000, abortMode: 'none', drawFail: false, supported: true }));
    out.push(choice<DecodeAction>({ op: 'decode', frameCount: 2, durationUs: 50_000, abortMode: 'none', drawFail: true, supported: true }));
    out.push(choice<DecodeAction>({ op: 'decode', frameCount: 2, durationUs: 50_000, abortMode: 'none', drawFail: false, supported: false }));
    return out;
  },
  act(w, action) {
    w.hosts.decoder.send(action);
  },
  check(w) {
    const snap = w.snapshots.decoder;
    expect(snap.openDecoders, 'image-decoder-always-closed').toEqual(0);
    expect(snap.openFrames, 'video-frames-always-closed').toEqual(0);
    const act = snap.lastAction;
    const res = snap.lastResult;
    if (!act || !res) return;

    const shouldAbort =
      act.abortMode === 'before' ||
      (act.supported &&
        act.frameCount > 0 &&
        !act.drawFail &&
        ((act.abortMode === 'mid' && act.frameCount >= 2) || act.abortMode === 'lateBlob'));

    if (shouldAbort) {
      assert(res.aborted && res.threw && res.errorName === 'AbortError', 'aborted-decode-must-reject');
      return;
    }

    assert(!res.threw, 'non-aborted-decode-must-not-reject');
    if (!act.supported || act.frameCount === 0 || act.drawFail) {
      assert(res.returnedNull, 'unsupported-empty-or-failed-decode-returns-null');
      return;
    }

    assert(!res.returnedNull, 'valid-supported-decode-must-succeed');
    expect(res.frameCount, 'decoded-frame-count-matches-cap').toEqual(Math.min(act.frameCount, MAX_DECODED_FRAMES));
    expect(res.totalFrames, 'total-frames-preserves-source-count').toEqual(act.frameCount);
    assert(res.minDurationMs >= MIN_DURATION_MS, 'duration-at-least-min-duration-ms');
    assert(res.seqValid, 'frame-sequence-input-valid');
  },
});
