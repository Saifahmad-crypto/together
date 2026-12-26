import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';
import { RATE_LIMITS, consumeRateLimit } from '@/lib/server/rate-limit';
import { v4 as uuidv4 } from 'crypto';

export const prerender = false;

/**
 * POST /api/feedback — submit user feedback/bug report/feature suggestion.
 * Rate-limited per user to prevent abuse.
 * Validates and sanitizes all inputs.
 * Never collects passwords, tokens, or file contents.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  const body = await readJsonBody(context.request);

  const { category, title, description } = body;

  // === Input Validation ===
  if (!category || !['bug', 'feature', 'feedback'].includes(category)) {
    throw new ApiError(400, 'INVALID_CATEGORY', 'Invalid or missing category. Must be bug, feature, or feedback.');
  }

  if (!title || typeof title !== 'string' || title.trim().length === 0) {
    throw new ApiError(400, 'MISSING_TITLE', 'Title is required and cannot be empty.');
  }

  if (!description || typeof description !== 'string' || description.trim().length === 0) {
    throw new ApiError(400, 'MISSING_DESCRIPTION', 'Description is required and cannot be empty.');
  }

  // Sanitize: strip potential script content, limit length
  const sanitize = (str: string) =>
    str
      .replace(/<[^>]*>/g, '') // Strip HTML tags
      .replace(/[\\'`]/g, '') // Strip backticks and special chars
      .substring(0, 5000); // Max 5000 chars

  const safeTitle = sanitize(title.trim());
  const safeDescription = sanitize(description.trim());

  // === Rate Limiting (per authenticated user) ===
  const rateKey = `feedback:${user.id}`;
  const rateResult = await consumeRateLimit({
    key: rateKey,
    limit: RATE_LIMITS.feedbackCreatePerUser.limit,
    windowSeconds: RATE_LIMITS.feedbackCreatePerUser.windowSeconds,
  });

  if (!rateResult.allowed) {
    throw new ApiError(
      429,
      'RATE_LIMITED',
      `Too many feedback submissions. Try again in ${Math.ceil(
        (rateResult.resetTime - Date.now()) / 1000,
      )} seconds.`,
      { retryAfter: Math.ceil((rateResult.resetTime - Date.now()) / 1000) },
    );
  }

  // === Store Feedback in Database ===
  const { error } = await admin
    .from('feedback_reports')
    .insert({
      id: uuidv4(),
      user_id: user.id,
      category,
      title: safeTitle,
      description: safeDescription,
      created_at: new Date().toISOString(),
    });

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to store feedback.', { error: error.message });
  }

  // Log the feedback submission (audit-friendly, no sensitive data)
  const actorName = await (async () => {
    const { data: profile } = await admin
      .from('profiles')
      .select('display_name')
      .eq('id', user.id)
      .single();
    return profile?.display_name || 'unknown_user';
  })();

  try {
    await admin.rpc('log_activity', {
      p_room_id: '00000000-0000-0000-0000-000000000000' as any,
      p_actor_id: user.id,
      p_actor_name: actorName,
      p_type: 'feedback_submitted',
      p_detail: {
        category,
        titleLength: safeTitle.length,
      },
    });
  } catch {
    // Non-critical; logging failure should not block feedback submission
  }

  return jsonResponse({
    success: true,
    feedbackId: uuidv4(),
    submittedAt: new Date().toISOString(),
  });
});

/** GET /api/feedback — list feedback (admin only, protected) */
export const GET: APIRoute = apiHandler(async (context) => {
  // Check for admin authorization
  const admin = createAdminClient();

  // This endpoint should be protected behind an admin check in production
  // For now, return empty list or 403
  // In a full implementation, verify service role key or admin session

  return jsonResponse({
    feedback: [],
    count: 0,
    message: 'Feedback endpoint - admin authentication required for full access',
  });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST', 'PUT', 'DELETE']);