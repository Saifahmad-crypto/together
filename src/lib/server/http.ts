import { ZodError } from 'zod';
import type { APIContext, APIRoute } from 'astro';
import type { ApiErrorCode } from '../types';

/** Error with an HTTP status and a stable machine-readable code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;
  readonly headers?: Record<string, string>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    options: { details?: Record<string, unknown>; headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.headers = options.headers;
  }
}

const BASE_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

/** `{ "data": ... }` envelope for successful responses. */
export function jsonResponse<T>(data: T, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify({ data }), {
    status: init.status ?? 200,
    headers: { ...BASE_HEADERS, ...(init.headers ?? {}) },
  });
}

/** `{ "error": { code, message, details? } }` envelope for failed responses. */
export function errorResponse(error: ApiError): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
    }),
    {
      status: error.status,
      headers: { ...BASE_HEADERS, ...(error.headers ?? {}) },
    },
  );
}

const MAX_BODY_BYTES = 16 * 1024;

/** Reads a JSON body with a small size cap. Throws ApiError (400/413). */
export async function readJsonBody(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'That request is too large.');
  }
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'We could not read that request.');
  }
  if (raw.length > MAX_BODY_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'That request is too large.');
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'We could not read that request.');
  }
}

/** Best-effort client IP from platform headers (Vercel sets x-forwarded-for / x-real-ip). */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'unknown';
}

/** Public origin used to build invitation links (never trusted for auth). */
export function getSiteOrigin(request: Request, configuredSiteUrl?: string): string {
  const configured = configuredSiteUrl?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  try {
    return new URL(request.url).origin;
  } catch {
    return '';
  }
}

/**
 * Wraps an API route with consistent error handling. Unexpected errors are
 * logged server-side and returned as a generic 500 — internal details never
 * leak to the client.
 */
export function apiHandler(handler: (context: APIContext) => Promise<Response> | Response): APIRoute {
  return async (context) => {
    try {
      return await handler(context);
    } catch (error) {
      if (error instanceof ApiError) return errorResponse(error);
      if (error instanceof ZodError) {
        const first = error.issues[0];
        return errorResponse(
          new ApiError(400, 'VALIDATION_ERROR', first?.message ?? 'Please check the details you entered.', {
            details: {
              issues: error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          }),
        );
      }
      console.error('[api] unhandled error:', error);
      return errorResponse(
        new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side. Please try again.'),
      );
    }
  };
}

export function methodNotAllowed(allowed: string[]): Response {
  return errorResponse(
    new ApiError(405, 'NOT_FOUND', 'Method not allowed.', { headers: { allow: allowed.join(', ') } }),
  );
}
