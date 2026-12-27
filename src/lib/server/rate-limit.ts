import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from './http';

/**
 * Rate limits for sensitive endpoints. Counters live in PostgreSQL
 * (public.rate_limits, incremented atomically by public.consume_rate_limit),
 * so limits hold across serverless instances and cold starts — unlike an
 * in-memory limiter.
 */
export const RATE_LIMITS = {
  /** Room-code preview: per authenticated user. */
  roomCodePreviewPerUser: { limit: 12, windowSeconds: 60 },
  /** Room-code preview: per client IP (catches attempts spread across accounts). */
  roomCodePreviewPerIp: { limit: 60, windowSeconds: 60 },
  /** Invitation-link preview: per authenticated user. */
  invitePreviewPerUser: { limit: 20, windowSeconds: 60 },
  invitePreviewPerIp: { limit: 90, windowSeconds: 60 },
  /** Join attempts re-validate the code/token, so they are limited separately. */
  roomJoinPerUser: { limit: 15, windowSeconds: 60 },
  roomJoinPerIp: { limit: 60, windowSeconds: 60 },
  /** Room creation: per user. */
  roomCreatePerUser: { limit: 20, windowSeconds: 3600 },
  /** Invitation creation: per user. */
  inviteCreatePerUser: { limit: 60, windowSeconds: 3600 },
  /** Password changes: per user. */
  passwordChangePerUser: { limit: 10, windowSeconds: 900 },
  /** File upload authorizations: per user (each uploaded file uses one). */
  fileInitPerUser: { limit: 240, windowSeconds: 3600 },
  /** Part URL refreshes / part completion reports / upload state polls. */
  fileUploadPollPerUser: { limit: 2400, windowSeconds: 3600 },
  /** File deletions and upload aborts: per user. */
  fileDeletePerUser: { limit: 240, windowSeconds: 3600 },
  /** Preview & download ticket issuance: per user. */
  fileDownloadPerUser: { limit: 1200, windowSeconds: 3600 },
  /** Room file listing & history: per user. */
  fileListPerUser: { limit: 1200, windowSeconds: 60 },
  /** Feedback submission: per authenticated user. */
  feedbackCreatePerUser: { limit: 5, windowSeconds: 3600 },
  /** Chat messages: per authenticated user, across all rooms (not bypassable by switching rooms). */
  chatMessagePerUser: { limit: 60, windowSeconds: 60 },
  /** Sensitive admin mutations (role changes, member removal, room customize): per user. */
  adminMutationPerUser: { limit: 60, windowSeconds: 3600 },
} as const;

export interface RateLimitRule {
  limit: number;
  windowSeconds: number;
}

interface RateLimitRow {
  allowed: boolean;
  remaining: number;
  retry_after_seconds: number;
}

export interface RateLimitOutcome {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/** Consume one unit from a named bucket. Fails loudly if the limiter is unavailable. */
export async function consumeRateLimit(
  admin: SupabaseClient,
  key: string,
  rule: RateLimitRule,
): Promise<RateLimitOutcome> {
  const { data, error } = await admin.rpc('consume_rate_limit', {
    p_key: key,
    p_limit: rule.limit,
    p_window_seconds: rule.windowSeconds,
  });
  if (error) throw new Error(`rate limiter unavailable: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as RateLimitRow | undefined;
  if (!row) throw new Error('rate limiter returned no result');
  return {
    allowed: row.allowed === true,
    remaining: Number(row.remaining ?? 0),
    retryAfterSeconds: Number(row.retry_after_seconds ?? rule.windowSeconds),
  };
}

/** Consumes every bucket in order; throws 429 RATE_LIMITED as soon as one is exhausted. */
export async function enforceRateLimits(
  admin: SupabaseClient,
  checks: Array<{ key: string; rule: RateLimitRule }>,
): Promise<void> {
  for (const { key, rule } of checks) {
    const outcome = await consumeRateLimit(admin, key, rule);
    if (!outcome.allowed) {
      const wait = Math.max(1, outcome.retryAfterSeconds);
      throw new ApiError(
        429,
        'RATE_LIMITED',
        `Too many attempts. Please wait ${wait} second${wait === 1 ? '' : 's'} and try again.`,
        {
          headers: { 'retry-after': String(wait) },
          details: { retryAfterSeconds: wait },
        },
      );
    }
  }
}
