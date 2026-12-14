# Horizontal placement

Move the overlay using the X field.

## Sub-features

- `placement-edit` accepts 12.
- `placement-render` leaves blue visible on the left.

## How to get to it (user POV)

Edit **X** under overlay placement controls.

## Driving it with Playwright

Preconditions: Load both PNG files.

- **Position.** Fill `#x-input` with `12`, blur it and read the value back. Wait for the download link to change and the button to become enabled. Require `overlay starts at 12` from the decoded GIF.

## Gotchas

The input previews show the original images. Check placement in the exported file.
