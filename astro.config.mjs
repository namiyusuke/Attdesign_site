// @ts-check
import { defineConfig } from 'astro/config';
import vercel from '@astrojs/vercel';
import photoire2026 from './scripts/photoire-2026.mjs';

// https://astro.build/config
export default defineConfig({
  output: 'static',
  adapter: vercel(),
  integrations: [
    // /2026/ の写真シートをビルド時に microCMS から作る
    photoire2026({
      endpoint: 'photo',
      imageField: 'image',
      orders: '-date',
      env: {
        serviceDomain: 'MICROCMS_SERVICE_DOMAIN',
        apiKey: 'MICROCMS_API_KEY',
      },
    }),
  ],
  server: {
    host: true,
  },
});
