// @ts-check
import { defineConfig, envField } from 'astro/config';
import react from '@astrojs/react';
import vercel from '@astrojs/vercel';
import tailwindcss from '@tailwindcss/vite';

// TOGETHER runs as an SSR app. On Vercel every page and API route is rendered
// on demand by the Node.js serverless runtime, which is what lets us enforce
// auth and room authorization on the server.
export default defineConfig({
  output: 'server',
  adapter: vercel({
    maxDuration: 15,
  }),
  integrations: [react()],
  vite: {
    plugins: [tailwindcss()],
  },
  server: {
    port: 4321,
    host: true,
  },
  devToolbar: { enabled: false },
  env: {
    schema: {
      // Public (inlined into the browser bundle) — safe for anyone to see.
      PUBLIC_SUPABASE_URL: envField.string({ context: 'client', access: 'public', url: true }),
      PUBLIC_SUPABASE_ANON_KEY: envField.string({ context: 'client', access: 'public' }),
      // Canonical origin used when building invitation links. Optional: when
      // empty, the request origin is used (works on Vercel previews).
      PUBLIC_SITE_URL: envField.string({ context: 'client', access: 'public', optional: true, default: '' }),
      // Server-only secrets — never bundled into client code.
      SUPABASE_SERVICE_ROLE_KEY: envField.string({ context: 'server', access: 'secret' }),
      // Key for deriving reproducible invitation tokens. Must be stable and at
      // least 32 characters. Rotating it invalidates all existing invite links.
      INVITE_TOKEN_SECRET: envField.string({ context: 'server', access: 'secret', min: 32 }),
    },
  },
});
