/**
 * Pure room-code / invitation-token helpers. No Node built-ins live here, so
 * this module is safe to import from both the browser and the server.
 */

export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 8;
export const INVITE_TOKEN_LENGTH = 43;

/** "k7m4 p2qx" → "K7M4P2QX" */
export function normalizeRoomCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** "K7M4P2QX" → "K7M4-P2QX" for display and for people reading it aloud. */
export function formatRoomCode(code: string): string {
  return code.length === ROOM_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export function isValidRoomCodeShape(code: string): boolean {
  return /^[A-Z0-9]{8}$/.test(code);
}

export function isInviteTokenShape(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}
