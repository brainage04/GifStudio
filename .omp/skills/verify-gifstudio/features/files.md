# Local file selection

Load a base and overlay from disk.

## Sub-features

- `files-base` selects blue.
- `files-overlay` selects orange.

## How to get to it (user POV)

Use the two file pickers on `/`.

## Driving it with Playwright

Preconditions: Start with a blank editor.

- **Load.** Supply `base.png` to `#base-file-input` and `overlay.png` to `#file-input`. Require enabled **Download GIF** and check both previews.

## Gotchas

URL imports and drag gestures are separate paths outside this file-picker check.
