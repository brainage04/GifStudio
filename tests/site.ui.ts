import { checkStaticSite } from '@brainage04/web-ui-checks/static-site';

const PICTURE = 'public/pfp.webp';

checkStaticSite({
  // The message lies over the picture and comes and goes with the rendering.
  expectedChanges: ['#status'],
  interactions: {
    '/': [
      { selector: '#base-file-input', action: 'upload', value: PICTURE },
      { selector: '#file-input', action: 'upload', value: PICTURE },
    ],
    '/who-is-this-kid/': [{ selector: '#picture-file-input', action: 'upload', value: PICTURE }],
  },
});
