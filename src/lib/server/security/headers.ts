/** 
 * Security headers middleware for Astron API routes.
 * Wrap your API handler with `useSecurityHeaders` to apply them automatically.
 */
export function useSecurityHeaders(handler: any) {
  return async (context: any) => {
    const response = await handler(context);

    // Don't modify non-JSON responses or non-2xx status codes
    if (!response || response.status >= 400) {
      return response;
    }

    // If it's already a Response object, add headers
    if (response instanceof Response) {
      const newHeaders = new Headers(response.headers);
      newHeaders.set('x-content-type-options', 'nosniff');
      newHeaders.set('x-frame-options', 'DENY');
      newHeaders.set('x-xss-protection', '1; mode=block');
      newHeaders.set('referrer-policy', 'strict-origin-when-cross-origin');
      newHeaders.set('content-security-policy', "default-src 'self' data: blob: 'unsafe-inline' https:;");
      newHeaders.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
      return new Response(response.body, {
        status: response.status,
        headers: newHeaders,
      });
    }

    // If it's a plain object (used with jsonResponse), we can't easily add headers
    // so the handler should return a Response directly if headers are needed
    return response;
  };
}