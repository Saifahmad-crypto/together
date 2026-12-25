const FLASH_KEY = 'together:flash';

export interface FlashMessage {
  tone: 'success' | 'info' | 'error';
  title: string;
  description?: string;
}

/** Queues a one-off toast that survives a full page reload. */
export function setFlash(message: FlashMessage): void {
  try {
    window.sessionStorage.setItem(FLASH_KEY, JSON.stringify(message));
  } catch {
    /* storage may be unavailable */
  }
}

/** Reads and clears the queued flash message, if any. */
export function consumeFlash(): FlashMessage | null {
  try {
    const raw = window.sessionStorage.getItem(FLASH_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(FLASH_KEY);
    const parsed = JSON.parse(raw) as Partial<FlashMessage>;
    if (typeof parsed.title !== 'string') return null;
    if (parsed.tone !== 'success' && parsed.tone !== 'info' && parsed.tone !== 'error') return null;
    return {
      tone: parsed.tone,
      title: parsed.title,
      ...(typeof parsed.description === 'string' ? { description: parsed.description } : {}),
    };
  } catch {
    return null;
  }
}
