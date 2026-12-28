import { bindings, defineConfig } from 'cf/config';

/**
 * Cloudflare Workers (Static Assets) configuration for the @astrojs/cloudflare
 * v15 adapter. Wrangler config files are intentionally NOT used: adapter v15
 * reads this file instead and throws if a wrangler config exists without it.
 *
 * NOTE on variables: cf has no `keep_vars` equivalent (its wrangler-migration
 * explicitly lists keep_vars as unsupported), and variables not declared here
 * are removed on deploy. The three PUBLIC_* variables are therefore declared
 * below via bindings.text(), with values read ONLY from the deploy-time
 * process environment — never from a local .env file (which holds emulator
 * values) and never hardcoded. Production values are validated strictly
 * below (hosted Supabase HTTPS URL; exact production site URL); a missing
 * or invalid value fails the build/deploy immediately. Secrets remain
 * dashboard-managed and are not declared here.
 *
 * Secrets (SUPABASE_SERVICE_ROLE_KEY, INVITE_TOKEN_SECRET, MAINTENANCE_SECRET,
 * R2_* credentials, …) are NOT declared here — set them as Worker secrets in
 * the Cloudflare dashboard / via `cf deploy --secrets-file`. Secrets persist
 * across deploys independently of this config.
 * See docs/CLOUDFLARE_DEPLOYMENT.md.
 */
function requiredPublicVar(name: string): string {
  // Deliberately no local .env fallback: this config is only safe to
  // build/deploy with explicit production values in the process environment
  // (see scripts/deploy-cloudflare.ps1). Error messages name the variable
  // only — values are never printed.
  const value = (process.env[name] ?? '').trim();
  if (!value) {
    throw new Error(
      `[cloudflare.config] ${name} is required in the deploy environment. ` +
        'Run scripts/deploy-cloudflare.ps1 or export the production values before building/deploying.'
    );
  }
  return value;
}

function validatePublicVars(
  vars: { publicSupabaseUrl: string; publicSupabaseAnonKey: string; publicSiteUrl: string },
  strict: boolean
): void {
  if (!strict) {
    // Local development (emulator): presence only, values may be localhost.
    if (!vars.publicSupabaseAnonKey) {
      throw new Error('[cloudflare.config] PUBLIC_SUPABASE_ANON_KEY must be non-empty.');
    }
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(vars.publicSupabaseUrl);
  } catch {
    throw new Error('[cloudflare.config] PUBLIC_SUPABASE_URL is not a valid URL.');
  }
  const isHosted =
    parsed.protocol === 'https:' &&
    parsed.hostname.endsWith('.supabase.co') &&
    parsed.hostname !== 'localhost' &&
    parsed.hostname !== '127.0.0.1';
  if (!isHosted) {
    throw new Error(
      '[cloudflare.config] PUBLIC_SUPABASE_URL must be a hosted Supabase HTTPS URL (*.supabase.co); localhost/emulator values are rejected.'
    );
  }
  if (!vars.publicSupabaseAnonKey) {
    throw new Error('[cloudflare.config] PUBLIC_SUPABASE_ANON_KEY must be non-empty.');
  }
  if (vars.publicSiteUrl !== 'https://together.saif4hmad.workers.dev') {
    throw new Error('[cloudflare.config] PUBLIC_SITE_URL must be exactly https://together.saif4hmad.workers.dev.');
  }
}

const publicVars = {
  publicSupabaseUrl: requiredPublicVar('PUBLIC_SUPABASE_URL'),
  publicSupabaseAnonKey: requiredPublicVar('PUBLIC_SUPABASE_ANON_KEY'),
  publicSiteUrl: requiredPublicVar('PUBLIC_SITE_URL'),
};

export default defineConfig(({ mode }) => {
  // Strict production validation everywhere except local development
  // (emulator values are legitimate there and never deployed).
  validatePublicVars(publicVars, mode !== 'development');

  return {
  worker: {
    name: 'together',
    // Adapter v15 requires compatibilityDate >= 2026-08-04.
    compatibilityDate: '2026-12-27',
    compatibilityFlags: ['nodejs_compat'],
    workersDev: true,
    // L2: no public preview URLs — version previews would be internet-
    // reachable copies of the Worker. Production workers.dev access and
    // dashboard-managed secrets are unaffected.
    previewUrls: false,
    // Custom entrypoint (src/worker.ts) wraps the Astro handler and adds the
    // scheduled maintenance trigger that replaces Vercel Cron.
    entrypoint: './src/worker.ts',
    assets: {
      notFoundHandling: '404-page',
    },
    triggers: [{ type: 'scheduled', schedule: '0 3 * * *' }],
    env: {
      PUBLIC_SUPABASE_URL: bindings.text(publicVars.publicSupabaseUrl),
      PUBLIC_SUPABASE_ANON_KEY: bindings.text(publicVars.publicSupabaseAnonKey),
      PUBLIC_SITE_URL: bindings.text(publicVars.publicSiteUrl),
    },
  },
  };
});
