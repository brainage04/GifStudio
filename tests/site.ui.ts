import { checkStaticSite } from '@brainage04/web-ui-checks/static-site';
import { expect, test } from '@playwright/test';

const PICTURE = 'public/pfp.webp';
const RENDER_TIMEOUT_MS = 60_000;

test('a single pixel remains editable without enlarging the exported rectangle', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const box = page.locator('#stage-overlay');
  const target = page.getByRole('group', { name: /^Overlay placement\./ });
  await expect(target).toBeVisible();
  await page.locator('#width-input').fill('1');
  await page.locator('#height-input').fill('1');
  await expect.poll(() => box.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThan(2);
  const bounds = await target.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(44);
  expect(bounds?.height).toBeGreaterThanOrEqual(44);
  await target.press('Shift+ArrowRight');
  await expect(page.locator('#width-input')).toHaveValue('2');
  await expect(page.locator('#height-input')).toHaveValue('1');
});

/** A chosen file shows its name and its own shape below its dropzone, which moves what comes after it. Panels side by
    side share a height. */
const newFile = (dropzone: string, ...panelsBelow: string[]) => [
  'main',
  '.studio-grid',
  '.studio-assets',
  '.asset-panel',
  '.asset-panel > .panel-copy',
  ...[`${dropzone} ~ *`, ...panelsBelow, '.editor-panel', 'footer'].flatMap((part) => [part, `${part} *`]),
];
const upload = (selector: string, expectedChanges: string[]) => ({
  selector,
  action: 'upload' as const,
  value: PICTURE,
  expectedChanges,
});

checkStaticSite({
  expectedChanges: [
    // The message lies over the picture.
    '#status',
    { controls: '.controls :is(input, select), #handles-toggle', changes: ['#stage-overlay', '#stage-overlay *'] },
  ],
  interactions: {
    '/': [
      upload('#base-file-input', newFile('#base-dropzone', '.asset-panel:has(#dropzone)')),
      // The base picture stays in the middle of its frame, which takes up the spare height.
      upload('#file-input', [
        ...newFile('#dropzone'),
        '.preview-frame:has(> #base-preview-image)',
        '#base-preview-image',
      ]),
    ],
    '/who-is-this-kid/': [
      upload('#picture-file-input', newFile('#picture-dropzone', '.asset-panel:has(#placement-stage)')),
    ],
  },
  setup: async (page) => {
    const download = page.locator('#download-button');
    if (await download.count()) await page.locator('#download-button:enabled').waitFor({ timeout: RENDER_TIMEOUT_MS });
  },
});
