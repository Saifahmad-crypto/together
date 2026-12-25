import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from './codes';

export {
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  formatRoomCode,
  isInviteTokenShape,
  isValidRoomCodeShape,
  normalizeRoomCode,
} from './codes';

/**
 * Room codes and invitation tokens — server-only cryptography.
 *
 * Room code:      8 characters from a 31-character unambiguous alphabet
 *                 (no 0/O, 1/I/L) → 31^8 ≈ 8.5 × 10^11 combinations.
 * Invitation token: 256-bit HMAC-SHA256 output, base64url encoded (43 chars).
 *                 token = HMAC(INVITE_TOKEN_SECRET, "<invitation id>.<nonce>")
 *                 Only sha256(token) is stored in the database.
 */

/** Cryptographically random, unbiased room code. */
export function generateRoomCode(): string {
  const alphabetLength = ROOM_CODE_ALPHABET.length;
  // Largest multiple of the alphabet size that fits in a byte (248 for 31).
  // Bytes at or above it are discarded so every character is equally likely.
  const limit = 256 - (256 % alphabetLength);
  let code = '';
  while (code.length < ROOM_CODE_LENGTH) {
    for (const byte of randomBytes(32)) {
      if (byte >= limit) continue;
      code += ROOM_CODE_ALPHABET[byte % alphabetLength];
      if (code.length === ROOM_CODE_LENGTH) break;
    }
  }
  return code;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Fresh identity for an invitation row (the id is also its primary key). */
export function newInvitationIdentity(): { id: string; nonce: string } {
  return { id: randomUUID(), nonce: randomBytes(16).toString('hex') };
}

/**
 * Re-derivable invitation token. The raw token is never persisted, yet the
 * server can reproduce the shareable link for the room owner at any time.
 * Requires a stable INVITE_TOKEN_SECRET (rotating it invalidates old links).
 */
export function deriveInviteToken(id: string, nonce: string, secret: string): string {
  return createHmac('sha256', secret).update(`${id}.${nonce}`, 'utf8').digest('base64url');
}
