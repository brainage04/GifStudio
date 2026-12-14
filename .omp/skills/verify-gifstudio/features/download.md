# GIF export

Save the rendered composition as a GIF.

## Sub-features

- `download-download` receives a file.
- `download-format` identifies GIF data.

## How to get to it (user POV)

Choose **Download GIF**.

## Driving it with Playwright

Preconditions: Wait for the download button to become enabled.

- **Export.** Click `#download-button`. Check the suggested filename in the log and open `result.gif` to inspect both colors.

## Gotchas

A filename alone cannot prove the file format. Require `GIF87a` or `GIF89a` at the start.
