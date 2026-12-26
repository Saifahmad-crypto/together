import type { APIRoute } from 'astro';
import { randomUUID } from 'node:crypto';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';
import { RATE_LIMITS, consumeRateLimit } from '@/lib/server/rate-limit';

export const prerender = false;

const CATEGORIES = ['bug', 'feature', 'feedback'] as const;
type FeedbackCategory = (typeof CATEGORIES)[number];

function sanitize(value: string): string {
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/[\\'`]/g, '')
    .substring(0, 5000);
}

/**
 * POST /api/feedback — submit a bug report / feature suggestion / feedback.
 * Authenticated, rate-limited per user, validated and sanitized server-side.
 * Never collects passwords, tokens, or file contents.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  const { category, title, description } = (await readJsonBody(context.request)) as {
    category?: unknown;
    title?: unknown;
    description?: unknown;
  };

  if (typeof category !== 'string' || !(CATEGORIES as readonly string[]).includes(category)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Category must be "bug", "feature", or "feedback".');
  }
  if (typeof title !== 'string' || title.trim().length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Title is required.');
  }
  if (typeof description !== 'string' || description.trim().length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Description is required.');
  }

  const outcome = await consumeRateLimit(admin, `feedback:${user.id}`, RATE_LIMITS.feedbackCreatePerUser);
  if (!outcome.allowed) {
    const wait = Math.max(1, outcome.retryAfterSeconds);
    throw new ApiError(429, 'RATE_LIMITED', `Too many feedback submissions. Try again in ${wait} seconds.`, {
      headers: { 'retry-after': String(wait) },
    });
  }

  const feedbackId = randomUUID();
  const { error } = await admin.from('feedback_reports').insert({
    id: feedbackId,
    user_id: user.id,
    category: category as FeedbackCategory,
    title: sanitize(title.trim()),
    description: sanitize(description.trim()),
  });

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to store feedback.');
  }

  return jsonResponse({ success: true, feedbackId, submittedAt: new Date().toISOString() }, { status: 201 });
});

/** GET /api/feedback — list the caller's own feedback reports. */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('feedback_reports')
    .select('id, category, title, description, created_at, resolved_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load feedback.');
  }
  return jsonResponse({ feedback: data ?? [], count: (data ?? []).length });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);
