---
name: verify-gifstudio
description: Verify GifStudio PNG file inputs, horizontal placement and GIF download.
---

# GifStudio verification

## Doctor

Run `nomad-heavy --status` and `test -x .omp/skills/verify-gifstudio/drive && test ! -e verify-proof && test ! -e dist` in a fresh disposable checkout. Require an eligible node with Nix and Node 24. Use a separate checkout for each run. Repeat after errors.

## Launch

```bash
root=~/agent-work/"${TASK:?set TASK to the task name}"/verify/GifStudio
mkdir -p "$root"
proof=$(mktemp -d "$root/files-placement-download.XXXXXX")
nomad-heavy --mem 2G --checkout "$PWD" --fetch verify-proof -- nix shell nixpkgs#chromium -c .omp/skills/verify-gifstudio/drive >"$proof/run.log" 2>&1
```

Look for `Loaded GifStudio`. The helper installs Playwright Core in scratch and starts sandboxed headless Chromium with a fresh profile.

## Drive

The helper creates solid blue and orange PNG files in disposable pages. Load them through the base and overlay file inputs, set X to 12 and download. Playwright serves the built files at `http://127.0.0.1/` without opening a port. External page requests are blocked. Read `skill://verify-gifstudio/features/README.md` for individual checks.

## Evidence

Require exit zero and `Verified GifStudio` in the log. Inspect `placement.png` and `placement.aria` for X. Open `result.gif` and check the orange overlay on blue. The helper decodes the file and requires the first orange pixel at X = 12 on the top row.

## Cleanup

The helper closes Chromium and removes its temporary dependencies. Move even partial output with `mv verify-proof "$proof/"`. Check `test -s "$proof"/verify-proof/*.aria` and inspect each image there before discarding the checkout.
