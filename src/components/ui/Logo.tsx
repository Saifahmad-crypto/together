import { cn } from '@/lib/cn';

/**
 * TOGETHER mark: two overlapping circles with their shared space filled in
 * ember — two things becoming one place.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" aria-hidden className={cn('size-7', className)}>
      <circle cx="12" cy="16" r="8.25" stroke="currentColor" strokeWidth="2.4" />
      <circle cx="20" cy="16" r="8.25" stroke="currentColor" strokeWidth="2.4" />
      <path d="M16 8.785a8.25 8.25 0 0 1 0 14.43 8.25 8.25 0 0 1 0-14.43Z" fill="var(--accent)" />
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
