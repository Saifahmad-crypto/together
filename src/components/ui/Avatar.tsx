import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { AVATAR_PALETTE, initialsOf } from '@/lib/format';
import type { AvatarColor } from '@/lib/types';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

const SIZES: Record<AvatarSize, string> = {
  xs: 'size-6 text-[10px]',
  sm: 'size-8 text-[11px]',
  md: 'size-10 text-xs',
  lg: 'size-12 text-sm',
  xl: 'size-20 text-2xl',
};

export function Avatar({
  name,
  avatarUrl,
  color = 'ember',
  size = 'md',
  className,
}: {
  name: string;
  avatarUrl?: string | null;
  color?: AvatarColor;
  size?: AvatarSize;
  className?: string;
}) {
  const [imageFailed, setImageFailed] = useState(false);

  // A new URL deserves a fresh attempt (e.g. after saving a new photo in Settings).
  useEffect(() => {
    setImageFailed(false);
  }, [avatarUrl]);

  const palette = AVATAR_PALETTE[color] ?? AVATAR_PALETTE.ember;

  if (avatarUrl && !imageFailed) {
    return (
      <img
        src={avatarUrl}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setImageFailed(true)}
        className={cn('shrink-0 rounded-full border border-line object-cover', SIZES[size], className)}
      />
    );
  }

  return (
    <span
      aria-hidden
      style={{ backgroundColor: palette.bg, color: palette.fg }}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold tracking-tight',
        SIZES[size],
        className,
      )}
    >
      {initialsOf(name)}
    </span>
  );
}
