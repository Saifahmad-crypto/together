import { z } from 'zod';
import { AVATAR_COLORS } from '../types';

const emptyToNull = (value: unknown) => {
  if (typeof value === 'string' && value.trim() === '') return null;
  return value;
};

const trimmedNullable = (max: number, label: string) =>
  z.preprocess(
    emptyToNull,
    z
      .string({ error: `${label} must be text.` })
      .trim()
      .max(max, `${label} can be up to ${max} characters.`)
      .nullable(),
  );

export const createRoomSchema = z.object({
  name: z
    .string({ error: 'Give your room a name.' })
    .trim()
    .min(1, 'Give your room a name.')
    .max(80, 'Room names can be up to 80 characters.'),
  description: trimmedNullable(280, 'Description').optional().default(null),
});

export const updateRoomSchema = z
  .object({
    name: z
      .string({ error: 'Give your room a name.' })
      .trim()
      .min(1, 'Give your room a name.')
      .max(80, 'Room names can be up to 80 characters.')
      .optional(),
    description: trimmedNullable(280, 'Description').optional(),
    // Per-room storage quota override in bytes; null falls back to the server default.
    storageQuotaBytes: z
      .number({ error: 'Room storage quota must be a number of bytes.' })
      .int('Room storage quota must be a whole number of bytes.')
      .positive('Room storage quota must be greater than zero.')
      .nullable()
      .optional(),
  })
  .refine(
    (value) => value.name !== undefined || value.description !== undefined || value.storageQuotaBytes !== undefined,
    { message: 'Nothing to update.' },
  );

/** A join target is EITHER a room code OR an invitation token — never both. */
export const joinTargetSchema = z.union([
  z.object({ code: z.string({ error: 'Enter a room code.' }).trim().min(1, 'Enter a room code.').max(64) }).strict(),
  z.object({ token: z.string({ error: 'Paste an invitation link.' }).trim().min(1, 'Paste an invitation link.').max(256) }).strict(),
]);

export const createInvitationSchema = z.object({
  label: trimmedNullable(60, 'Label').optional().default(null),
  email: z.preprocess(
    (value) => {
      const cleaned = emptyToNull(value);
      return typeof cleaned === 'string' ? cleaned.trim().toLowerCase() : cleaned;
    },
    z
      .email({ error: 'Enter a valid email address.' })
      .max(254, 'That email address is too long.')
      .nullable(),
  )
    .optional()
    .default(null),
  expiresInHours: z
    .union([z.literal(24), z.literal(168), z.literal(720), z.null()], {
      error: 'Choose a valid expiry.',
    })
    .optional()
    .default(168),
  maxUses: z
    .union([z.number().int().min(1, 'Allow at least 1 use.').max(100, 'Allow at most 100 uses.'), z.null()], {
      error: 'Maximum uses must be a whole number between 1 and 100.',
    })
    .optional()
    .default(null),
});

export const updateProfileSchema = z
  .object({
    displayName: z
      .string({ error: 'Display name must be text.' })
      .trim()
      .min(1, 'Display name can’t be empty.')
      .max(60, 'Display names can be up to 60 characters.')
      .optional(),
    avatarColor: z.enum(AVATAR_COLORS as unknown as [string, ...string[]], {
      error: 'Choose one of the available avatar colours.',
    }).optional(),
    avatarUrl: z.preprocess(
      emptyToNull,
      z
        .url({ error: 'Enter a valid image URL.' })
        .max(2048, 'That URL is too long.')
        .refine((value) => value.startsWith('https://'), 'Image URLs must start with https://')
        .nullable(),
    ).optional(),
    theme: z.enum(['light', 'dark', 'system'], { error: 'Choose light, dark or system.' }).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update.' });

export const changePasswordSchema = z.object({
  currentPassword: z.string().max(200).optional().default(''),
  newPassword: z
    .string({ error: 'Enter a new password.' })
    .min(8, 'Use at least 8 characters for your new password.')
    .max(72, 'Passwords can be up to 72 characters.'),
});

export const deleteAccountSchema = z.object({
  confirmation: z.literal('DELETE', { error: 'Type DELETE to confirm.' }),
});

// ---------------------------------------------------------------------------
// Phase 2 — file engine
// ---------------------------------------------------------------------------

export const uploadInitSchema = z
  .object({
    fileName: z
      .string({ error: 'Choose a file to upload.' })
      .min(1, 'Choose a file to upload.')
      .max(512, 'That filename is too long.'),
    sizeBytes: z
      .number({ error: 'That file size is invalid.' })
      .int('That file size is invalid.')
      .min(0, 'That file size is invalid.')
      .max(Number.MAX_SAFE_INTEGER, 'That file is too large.'),
  })
  .strict();

export const uploadPartReportSchema = z
  .object({
    partNumber: z.number().int().min(1).max(10000),
    etag: z.string().trim().max(200).optional(),
  })
  .strict();

export const uploadPartUrlsSchema = z
  .object({
    partNumbers: z.array(z.number().int().min(1).max(10000)).min(1).max(1000),
  })
  .strict();

export const zipDownloadSchema = z
  .object({
    fileIds: z.array(z.string().uuid('That file id isn’t valid.')).min(1, 'Choose at least one file to download.').max(100),
  })
  .strict();
