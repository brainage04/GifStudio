import { checkStaticSite } from '@brainage04/web-ui-checks/static-site';

const PICTURE = 'public/pfp.webp';
const RENDER_TIMEOUT_MS = 60_000;
/** A chosen file shows its name and its own shape, which moves what is around and below it. */
const newFile = ['main', '.studio-grid', '.studio-grid *', 'footer', 'footer *'];

checkStaticSite({
  // The message lies over the picture, and the picture's parts follow the numbers and the handles.
  expectedChanges: ['#status', '.placement-stage *'],
  interactions: {
    '/': [
      { selector: '#base-file-input', action: 'upload', value: PICTURE, expectedChanges: newFile },
      { selector: '#file-input', action: 'upload', value: PICTURE, expectedChanges: newFile },
    ],
    '/who-is-this-kid/': [
      { selector: '#picture-file-input', action: 'upload', value: PICTURE, expectedChanges: newFile },
    ],
  },
  setup: async (page) => {
    const download = page.locator('#download-button');
    if (await download.count()) await page.locator('#download-button:enabled').waitFor({ timeout: RENDER_TIMEOUT_MS });
  },
});
