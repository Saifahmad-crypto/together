/**
 * Structured server error reporting helper.
 * Always logs structured JSON to stderr; if ERROR_WEBHOOK_URL is configured,
 * forwards a sanitized error payload asynchronously.
 */
export async function reportServerError(
  context: string,
  error: unknown,
  meta?: Record<string, unknown>,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : undefined;
  const payload = {
    level: 'error',
    context,
    message,
    meta: meta ?? {},
    timestamp: new Date().toISOString(),
  };

  console.error(JSON.stringify({ ...payload, stack }));

  const webhookUrl = (process.env.ERROR_WEBHOOK_URL ?? '').trim();
  if (!webhookUrl) return;

  try {
    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    // Never let monitoring failures break request handling.
  }
}
