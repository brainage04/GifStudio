import {
  keyboardBoxEdit,
  resizeBox,
  resizeDirections,
  type Box,
  type ResizeDirection,
  type ResizeOptions,
} from '../lib/boxGeometry';

export interface BoxEditorOptions {
  stage: HTMLElement;
  element: HTMLElement;
  space: () => { width: number; height: number };
  current: () => Box;
  resizeOptions: (start: Box, shiftKey: boolean) => ResizeOptions;
  move: (start: Box, dx: number, dy: number) => Box;
  onStart?: () => void;
  onChange: (box: Box, done: boolean) => void;
  enabled?: () => boolean;
}

type ActivePointer = {
  pointerId: number;
  target: HTMLElement;
  direction: ResizeDirection | null;
  startClientX: number;
  startClientY: number;
  start: Box;
  scale: number;
};

const isResizeDirection = (value: string | undefined): value is ResizeDirection =>
  resizeDirections.some((direction) => direction === value);

// The exported rectangle can be a single source pixel. Only the interactive
// layer grows; keep its extra area on the stage, including at the edges.
const MIN_TARGET = 44;
const targetOffset = (start: number, size: number, limit: number) =>
  size >= MIN_TARGET ? 0 : Math.max(-start, Math.min((size - MIN_TARGET) / 2, limit - start - MIN_TARGET));

export const createBoxEditor = (options: BoxEditorOptions) => {
  const { stage, element } = options;
  const target = element.querySelector<HTMLElement>('.box-target')!;
  target.style.minWidth = target.style.minHeight = `${MIN_TARGET}px`;
  for (const direction of resizeDirections) {
    const handle = document.createElement('div');
    handle.className = `resize-handle resize-handle-${direction}`;
    handle.dataset.direction = direction;
    handle.setAttribute('aria-hidden', 'true');
    element.append(handle);
  }

  const stageScale = (width = options.space().width) => stage.getBoundingClientRect().width / (width || 1);
  let active: ActivePointer | null = null;
  let pending: { clientX: number; clientY: number; shiftKey: boolean } | null = null;
  let frame = 0;

  const applyPending = () => {
    frame = 0;
    if (!active || !pending) {
      return;
    }
    const dx = (pending.clientX - active.startClientX) / active.scale;
    const dy = (pending.clientY - active.startClientY) / active.scale;
    const shiftKey = pending.shiftKey;
    pending = null;
    options.onChange(
      active.direction
        ? resizeBox(active.start, active.direction, dx, dy, options.resizeOptions(active.start, shiftKey))
        : options.move(active.start, dx, dy),
      false,
    );
  };

  element.addEventListener('pointerdown', (event) => {
    const scale = stageScale();
    if ((options.enabled && !options.enabled()) || !(event.target instanceof HTMLElement) || !scale) {
      return;
    }
    const direction = event.target.dataset.direction;
    event.preventDefault();
    target.focus({ preventScroll: true });
    event.stopPropagation();
    active = {
      pointerId: event.pointerId,
      target: event.target,
      direction: isResizeDirection(direction) ? direction : null,
      startClientX: event.clientX,
      startClientY: event.clientY,
      start: options.current(),
      scale,
    };
    event.target.setPointerCapture(event.pointerId);
    options.onStart?.();
  });

  window.addEventListener('pointermove', (event) => {
    if (!active || event.pointerId !== active.pointerId) {
      return;
    }
    pending = { clientX: event.clientX, clientY: event.clientY, shiftKey: event.shiftKey };
    frame ||= window.requestAnimationFrame(applyPending);
  });

  const end = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) {
      return;
    }
    if (frame) {
      window.cancelAnimationFrame(frame);
      applyPending();
    }
    if (active.target.hasPointerCapture(event.pointerId)) {
      active.target.releasePointerCapture(event.pointerId);
    }
    active = null;
    options.onChange(options.current(), true);
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);

  element.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    if (options.enabled && !options.enabled()) {
      return;
    }
    const start = options.current();
    const next = keyboardBoxEdit(start, event.key, event.shiftKey, options.move, options.resizeOptions(start, false));
    if (!next) {
      return;
    }
    event.preventDefault();
    if (next.x === start.x && next.y === start.y && next.width === start.width && next.height === start.height) {
      return;
    }
    options.onChange(next, false);
    options.onChange(options.current(), true);
  });

  return {
    layout: (box: Box) => {
      const space = options.space();
      const scale = active?.scale ?? stageScale(space.width);
      const x = box.x * scale;
      const y = box.y * scale;
      const width = box.width * scale;
      const height = box.height * scale;
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      element.style.width = `${width}px`;
      element.style.height = `${height}px`;
      target.style.left = `${targetOffset(x, width, space.width * scale)}px`;
      target.style.top = `${targetOffset(y, height, space.height * scale)}px`;
    },
  };
};

export const showCrop = (image: HTMLElement, crop: Box, natural: { width: number; height: number }) => {
  image.style.width = `${(natural.width / crop.width) * 100}%`;
  image.style.height = `${(natural.height / crop.height) * 100}%`;
  image.style.left = `${(-crop.x / crop.width) * 100}%`;
  image.style.top = `${(-crop.y / crop.height) * 100}%`;
};
