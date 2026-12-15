import type { SiteConfig } from '@brainage04/astro-shell/config';

const siteName = 'Gif Studio';

export const siteConfig = {
  siteName,
  description: 'Browser-based GIF overlay renderer by brainage04.',
  navItems: [
    { name: siteName, href: '/' },
    { name: 'WhoIsThisKid', href: '/who-is-this-kid/' },
    { name: 'Main site', href: 'https://brainage04.github.io/', external: true },
  ],
  sourceHref: 'https://github.com/brainage04/GifStudio',
  faviconHref: '/pfp.webp',
  faviconType: 'image/webp',
  image: '/pfp.webp',
  themeColor: '#171218',
  themeColorLight: '#fbf5f8',
  ownerHref: 'https://github.com/brainage04',
  ownerName: 'brainage04',
} as const satisfies SiteConfig;
