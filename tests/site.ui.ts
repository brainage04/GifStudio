import { checkStaticSite } from '@brainage04/web-ui-checks/static-site';

const PICTURE = 'public/pfp.webp';
const RENDER_TIMEOUT_MS = 60_000;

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
