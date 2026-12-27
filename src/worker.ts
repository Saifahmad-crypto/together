import { handle } from '@astrojs/cloudflare/handler';
import { createAdminClient } from '@/lib/server/supabase';
import { runMaintenance } from '@/lib/server/files';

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

// Guards against overlapping scheduled executions within this isolate.
// (Across isolates the maintenance pass itself is idempotent: expiry/abort
// RPCs and job claiming are safe to run concurrently, worst case duplicated
// work, never corruption.)
let maintenanceRunning = false;

/**
 * Custom Worker entrypoint (referenced by cloudflare.config.ts).
 *
 * - fetch: delegates to the Astro Cloudflare handler unchanged.
 * - scheduled: runs the maintenance pass DIRECTLY in-process (no HTTP
 *   self-fetch, which is unreliable from a Worker to its own public URL).
 *   The HTTP endpoint /api/maintenance/process remains secret-protected for
 *   external schedulers; this path never leaves the Worker. Errors are
 *   logged and rethrown so the invocation is marked failed.
 */
export default {
  fetch(request: Request, env: CfEnv, ctx: CfContext) {
    return handle(request, env, ctx);
  },

  async scheduled(event: ScheduledEventLike, _env: CfEnv, ctx: ExecutionContextLike) {
    if (maintenanceRunning) {
      console.warn(`[maintenance] scheduled run (cron=${event.cron}) skipped: previous run still in progress in this isolate`);
      return;
    }
    const run = async () => {
      maintenanceRunning = true;
      try {
        const summary = await runMaintenance(createAdminClient());
        console.log(`[maintenance] scheduled run (cron=${event.cron}) completed`, summary);
      } catch (error) {
        console.error(`[maintenance] scheduled run (cron=${event.cron}) failed:`, error);
        throw error;
      } finally {
        maintenanceRunning = false;
      }
    };
    ctx.waitUntil(run());
  },
};
