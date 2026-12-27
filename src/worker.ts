import { handle } from '@astrojs/cloudflare/handler';
import { MAINTENANCE_SECRET } from 'astro:env/server';

type CfEnv = Parameters<typeof handle>[1];
type CfContext = Parameters<typeof handle>[2];

interface ScheduledEventLike {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

/**
 * Custom Worker entrypoint (referenced by cloudflare.config.ts).
 *
 * - fetch: delegates to the Astro Cloudflare handler unchanged.
 * - scheduled: replaces the Vercel Cron job (`vercel.json`, kept for the
 *   existing Vercel production). It calls the same authenticated maintenance
 *   endpoint on this deployment with MAINTENANCE_SECRET; requires
 *   PUBLIC_SITE_URL to be set on the Worker. If either is missing it logs and
 *   no-ops rather than failing silently in a loop.
 */
export default {
  fetch(request: Request, env: CfEnv, ctx: CfContext) {
    return handle(request, env, ctx);
  },

  async scheduled(event: ScheduledEventLike, env: CfEnv, ctx: ExecutionContextLike) {
    const run = async () => {
      // PUBLIC_SITE_URL is a client-context var in the Astro schema, so read
      // it from the Worker environment bindings passed to this handler.
      const siteUrl = ((env as unknown as { PUBLIC_SITE_URL?: string }).PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '');
      const secret = (MAINTENANCE_SECRET ?? '').trim();
      if (!siteUrl || secret.length < 16) {
        console.warn(
          '[maintenance] scheduled run skipped: PUBLIC_SITE_URL and a 16+ char MAINTENANCE_SECRET must be set on the Worker.'
        );
        return;
      }
      const res = await fetch(`${siteUrl}/api/maintenance/process`, {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}` },
      });
      if (!res.ok) {
        console.error(`[maintenance] scheduled run (cron=${event.cron}) failed with status ${res.status}`);
      }
    };
    ctx.waitUntil(run());
  },
};
