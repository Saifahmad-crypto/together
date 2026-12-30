import { cn } from '@/lib/cn';

/**
 * TOGETHER mark: two interlocking rounded frames with a shared ember core —
 * two devices / people meeting in one place.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden className={cn('size-7', className)}>
      <rect
        x="4"
        y="7.5"
        width="15"
        height="17"
        rx="6"
        stroke="currentColor"
        strokeWidth="2.3"
      />
      <rect
        x="13"
        y="7.5"
        width="15"
        height="17"
        rx="6"
        stroke="currentColor"
        strokeWidth="2.3"
      />
      <rect
        x="13.25"
        y="10.25"
        width="5.5"
        height="11.5"
        rx="2.75"
        fill="var(--accent)"
      />
      <circle cx="16" cy="16" r="1.5" fill="var(--paper, #fff)" />
    </svg>
  );
}

export function Logo({
  href = '/',
  className,
  wordmarkClassName,
  onClick,
}: {
  href?: string;
  className?: string;
  wordmarkClassName?: string;
  onClick?: () => void;
}) {
  return (
    <a
      href={href}
      onClick={onClick}
      aria-label="TOGETHER — home"
      className={cn(
        'group inline-flex items-center gap-2.5 rounded-full text-ink transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent',
        className,
      )}
    >
      <LogoMark className="size-[26px] transition-transform duration-500 ease-soft group-hover:rotate-[-8deg]" />
      <span className={cn('text-[13px] font-semibold uppercase leading-none tracking-[0.22em]', wordmarkClassName)}>
        Together
      </span>
    </a>
  );
}
