import { FFmpeg } from '@ffmpeg/ffmpeg';
import coreUrl from '@ffmpeg/core?url';
import wasmUrl from '@ffmpeg/core/wasm?url';
import { GifRenderer } from '../lib/GifRenderer';

export const appBase = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/`;

export const requireElement = <ElementType extends HTMLElement>(
  id: string,
  constructor: new (...args: never[]) => ElementType,
) => {
  const element = document.getElementById(id);
  if (!(element instanceof constructor)) {
    throw new Error(`Missing #${id}`);
  }
  return element;
};

export const errorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
};

const supportedImageName = /\.(gif|jpe?g|png|webp)$/i;

// Dropped files and CORS responses may omit MIME type, so check extension too.
export const isSupportedImage = (file: File) => file.type.startsWith('image/') || supportedImageName.test(file.name);

const filenameFromUrl = (value: string, fallback: string) => {
  try {
    const name = new URL(value).pathname.split('/').pop();
    return name || fallback;
  } catch {
    return fallback;
  }
};

export const fetchRemoteFile = async (value: string, accept: string, fallback: string, signal: AbortSignal) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('URL is invalid.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only http and https image URLs are supported.');
  }
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: accept }, signal });
  } catch (error) {
    throw new Error(
      'The remote host did not allow this browser to fetch the image (CORS) or the network request failed.',
      { cause: error },
    );
  }
  if (!response.ok) {
    throw new Error(`Remote image fetch failed: ${response.status} ${response.statusText}`.trim());
  }
  return new File([await response.blob()], filenameFromUrl(url.href, fallback), {
    type: response.headers.get('Content-Type') || 'application/octet-stream',
  });
};

export const bindDropzone = (zone: HTMLElement, onFiles: (files: FileList | null) => void) => {
  for (const eventName of ['dragenter', 'dragover']) {
    zone.addEventListener(eventName, (event) => {
      event.preventDefault();
      zone.classList.add('is-dragging');
    });
  }
  for (const eventName of ['dragleave', 'drop']) {
    zone.addEventListener(eventName, (event) => {
      event.preventDefault();
      zone.classList.remove('is-dragging');
    });
  }
  zone.addEventListener('drop', (event) => onFiles(event.dataTransfer?.files ?? null));
};

export const pastedImage = (event: ClipboardEvent) => {
  const item = Array.from(event.clipboardData?.items ?? []).find(
    (entry) => entry.kind === 'file' && entry.type.startsWith('image/'),
  );
  const clipboardFile = item?.getAsFile();
  if (!clipboardFile) {
    return null;
  }
  return clipboardFile.name
    ? clipboardFile
    : new File([clipboardFile], `pasted-image.${clipboardFile.type.split('/')[1] || 'png'}`, {
        type: clipboardFile.type,
      });
};

export const flashDropzone = (zone: HTMLElement) => {
  zone.classList.add('is-dragging');
  window.setTimeout(() => zone.classList.remove('is-dragging'), 600);
};

export const manageImageLoading = (images: readonly HTMLImageElement[]) => {
  const sync = () => {
    for (const image of images) {
      image.loading = image.getBoundingClientRect().top + window.scrollY < window.innerHeight ? 'eager' : 'lazy';
    }
  };
  const queue = () => {
    window.requestAnimationFrame(sync);
  };
  window.addEventListener('resize', queue);
  queue();
  return queue;
};

export const enableDownload = (link: HTMLAnchorElement, button: HTMLButtonElement, url: string, filename: string) => {
  link.href = url;
  link.download = filename;
  button.disabled = false;
  button.classList.remove('disabled');
  button.removeAttribute('aria-disabled');
};

export const disableDownloadControl = (link: HTMLAnchorElement, button: HTMLButtonElement) => {
  link.removeAttribute('href');
  button.disabled = true;
  button.classList.add('disabled');
  button.setAttribute('aria-disabled', 'true');
};

export const createRenderer = () => {
  const ffmpeg = new FFmpeg();
  let lastLog = '';
  ffmpeg.on('log', ({ message }) => {
    const line = message.trim();
    if (line) {
      lastLog = `${lastLog} ${line}`.trim().slice(-400);
    }
  });

  return {
    renderer: new GifRenderer(ffmpeg, { coreURL: coreUrl, wasmURL: wasmUrl }),
    resetLog: () => {
      lastLog = '';
    },
    logDetail: () => {
      const detail = lastLog
        .split(/[\r\n]+/)
        .map((line) => line.trim())
        .filter((line) => line && !/^Last message repeated/.test(line))
        .pop();
      return detail ? ` ${detail.slice(0, 200)}` : '';
    },
  };
};
