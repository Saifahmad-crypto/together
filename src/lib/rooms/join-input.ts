import { formatRoomCode, isInviteTokenShape, isValidRoomCodeShape, normalizeRoomCode } from './codes';

export type ParsedJoinInput =
  | { kind: 'invite'; token: string }
  | { kind: 'code'; code: string }
  | { kind: 'empty' }
  | { kind: 'invalid' };

/**
 * Understands anything a person might paste into "Join a room":
 *   K7M4-P2QX · k7m4p2qx · "k7m4 p2qx"
 *   https://together.app/join?invite=<token>   (or ?code=…, or just the token)
 * Works identically in the browser and on the server.
 */
export function parseJoinInput(raw: string): ParsedJoinInput {
  const value = raw.trim();
  if (!value) return { kind: 'empty' };

  // A full invitation URL, or a path + query string.
  if (/^https?:\/\//i.test(value) || value.startsWith('/') || value.startsWith('?')) {
    try {
      const url = new URL(value, 'https://together.local');
      const invite = url.searchParams.get('invite');
      if (invite) {
        const token = invite.trim();
        return isInviteTokenShape(token) ? { kind: 'invite', token } : { kind: 'invalid' };
      }
      const code = url.searchParams.get('code');
      if (code) {
        const normalized = normalizeRoomCode(code);
        return isValidRoomCodeShape(normalized) ? { kind: 'code', code: normalized } : { kind: 'invalid' };
      }
      return { kind: 'invalid' };
    } catch {
      return { kind: 'invalid' };
    }
  }

  // A bare invitation token (contains URL-safe characters that never appear in room codes).
  if (isInviteTokenShape(value)) return { kind: 'invite', token: value };

  // A bare room code, possibly dashed or spaced.
  const normalized = normalizeRoomCode(value);
  if (isValidRoomCodeShape(normalized)) return { kind: 'code', code: normalized };

  return { kind: 'invalid' };
}

export function formatCodeForHumans(code: string): string {
  return formatRoomCode(code);
}
