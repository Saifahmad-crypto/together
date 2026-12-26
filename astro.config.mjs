// @ts-check
import { defineConfig, envField } from 'astro/config';
import react from '@astrojs/react';
import vercel from '@astrojs/vercel';
import tailwindcss from '@tailwindcss/vite';

// TOGETHER runs as an SSR app. On Vercel every page and API route is rendered
// on demand by the Node.js serverless runtime, which is what lets us enforce
// auth and room authorization on the server.
//
// maxDuration is per function invocation. 300s is the maximum on Vercel Hobby
// with Fluid compute (the default for new projects) and is within the Pro
// limit (800s). It matters for two routes that legitimately take longer than
// a few seconds: ZIP downloads stream every selected object through the
// function, and the scheduled maintenance pass can drain up to 100 deletion
// jobs. Uploads do NOT pass through the function - file bytes go directly
// from the browser to R2 with presigned URLs - so this does not affect them.
export default defineConfig({
  output: 'server',
  adapter: vercel({
    maxDuration: 300,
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

      // ----- Phase 2: Cloudflare R2 (S3-compatible) file storage -----
      // Server-only. Credentials are never exposed to the browser. Set
      // R2_ACCOUNT_ID for Cloudflare, or R2_ENDPOINT for an S3-compatible
      // endpoint (the local test stack uses http://127.0.0.1:19000).
      R2_ACCOUNT_ID: envField.string({ context: 'server', access: 'secret', optional: true, default: '' }),
      R2_ACCESS_KEY_ID: envField.string({ context: 'server', access: 'secret', optional: true, default: '' }),
      R2_SECRET_ACCESS_KEY: envField.string({ context: 'server', access: 'secret', optional: true, default: '' }),
      R2_BUCKET: envField.string({ context: 'server', access: 'secret', optional: true, default: 'together-files' }),
      R2_ENDPOINT: envField.string({ context: 'server', access: 'secret', optional: true, default: '' }),
      R2_REGION: envField.string({ context: 'server', access: 'secret', optional: true, default: 'auto' }),
      R2_FORCE_PATH_STYLE: envField.string({ context: 'server', access: 'secret', optional: true, default: 'false' }),

      // ----- Phase 2: file engine quotas, limits & URL lifetimes -----
      FILES_MAX_FILE_SIZE_BYTES: envField.string({ context: 'server', access: 'secret', optional: true, default: '104857600' }),
      FILES_MULTIPART_THRESHOLD_BYTES: envField.string({ context: 'server', access: 'secret', optional: true, default: '8388608' }),
      FILES_MULTIPART_PART_SIZE_BYTES: envField.string({ context: 'server', access: 'secret', optional: true, default: '8388608' }),
      FILES_ACCOUNT_QUOTA_BYTES: envField.string({ context: 'server', access: 'secret', optional: true, default: '1073741824' }),
      FILES_ROOM_QUOTA_BYTES: envField.string({ context: 'server', access: 'secret', optional: true, default: '536870912' }),
      FILES_UPLOAD_URL_TTL_SECONDS: envField.string({ context: 'server', access: 'secret', optional: true, default: '900' }),
      FILES_DOWNLOAD_URL_TTL_SECONDS: envField.string({ context: 'server', access: 'secret', optional: true, default: '120' }),
      FILES_PREVIEW_URL_TTL_SECONDS: envField.string({ context: 'server', access: 'secret', optional: true, default: '300' }),
      FILES_SESSION_TTL_HOURS: envField.string({ context: 'server', access: 'secret', optional: true, default: '24' }),
      FILES_DEFAULT_EXPIRY_DAYS: envField.string({ context: 'server', access: 'secret', optional: true, default: '30' }),
      // Shared secret for the maintenance endpoint (Vercel Cron / scheduler).
      MAINTENANCE_SECRET: envField.string({ context: 'server', access: 'secret', optional: true, default: '' }),

      // ----- Guest-first access (Phase 14) -----
      // Hours a guest session stays valid (default 24).
      GUEST_SESSION_HOURS: envField.string({ context: 'server', access: 'secret', optional: true, default: '24' }),
      // Max rooms a single guest identity may create (default 3; 0 = unlimited).
      GUEST_MAX_ROOMS_CREATED: envField.string({ context: 'server', access: 'secret', optional: true, default: '3' }),
      // Max rooms a single guest identity may join (default 10; 0 = unlimited).
      GUEST_MAX_ROOMS_JOINED: envField.string({ context: 'server', access: 'secret', optional: true, default: '10' }),
    },
  },
});
