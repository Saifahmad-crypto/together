import { useId, useState, type ComponentPropsWithRef, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { cn } from '@/lib/cn';

const CONTROL =
  'w-full rounded-xl border border-line bg-surface text-sm text-ink transition-[border-color,box-shadow,background-color] duration-200 placeholder:text-ink-3 hover:border-line-strong focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/12 disabled:opacity-60 disabled:cursor-not-allowed aria-[invalid=true]:border-danger aria-[invalid=true]:focus:ring-danger/15';

export function Field({
  label,
  htmlFor,
  hint,
  error,
  optional,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={htmlFor} className="text-[13px] font-medium text-ink">
          {label}
        </label>
        {optional ? <span className="text-[11px] text-ink-3">Optional</span> : null}
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-[12.5px] leading-snug text-danger">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[12.5px] leading-snug text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}

interface InputProps extends ComponentPropsWithRef<'input'> {
  invalid?: boolean;
}

export function Input({ className, invalid, ...rest }: InputProps) {
  return <input className={cn(CONTROL, 'h-11 px-3.5', className)} aria-invalid={invalid || undefined} {...rest} />;
}

interface TextareaProps extends ComponentPropsWithRef<'textarea'> {
  invalid?: boolean;
}

export function Textarea({ className, invalid, rows = 3, ...rest }: TextareaProps) {
  return (
    <textarea
      rows={rows}
      className={cn(CONTROL, 'resize-none px-3.5 py-2.5 leading-relaxed', className)}
      aria-invalid={invalid || undefined}
      {...rest}
    />
  );
}

interface SelectProps extends ComponentPropsWithRef<'select'> {
  invalid?: boolean;
}

export function Select({ className, invalid, children, ...rest }: SelectProps) {
  return (
    <select
      className={cn(
        CONTROL,
        'h-11 cursor-pointer appearance-none bg-[length:16px] bg-[right_0.9rem_center] bg-no-repeat px-3.5 pr-10',
        className,
      )}
      style={{
        backgroundImage:
          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='%238b8579' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 7.5 10 12.5 15 7.5'/%3E%3C/svg%3E\")",
      }}
      aria-invalid={invalid || undefined}
      {...rest}
    >
      {children}
    </select>
  );
}

interface PasswordInputProps extends Omit<ComponentPropsWithRef<'input'>, 'type'> {
  invalid?: boolean;
}

export function PasswordInput({ className, invalid, ...rest }: PasswordInputProps) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input
        type={visible ? 'text' : 'password'}
        className={cn(CONTROL, 'h-11 px-3.5 pr-12', className)}
        aria-invalid={invalid || undefined}
        {...rest}
      />
      <button
        type="button"
        onClick={() => setVisible((current) => !current)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        className="absolute right-1.5 top-1/2 inline-flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
      >
        {visible ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      </button>
    </div>
  );
}

/** Simple labelled checkbox used in settings / dialogs. */
export function Checkbox({
  label,
  description,
  className,
  ...rest
}: ComponentPropsWithRef<'input'> & { label: ReactNode; description?: ReactNode }) {
  const id = useId();
  return (
    <label htmlFor={rest.id ?? id} className={cn('flex cursor-pointer items-start gap-3 text-sm', className)}>
      <input
        type="checkbox"
        id={rest.id ?? id}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--accent)]"
        {...rest}
      />
      <span>
        <span className="font-medium text-ink">{label}</span>
        {description ? <span className="block text-[12.5px] leading-snug text-ink-3">{description}</span> : null}
      </span>
    </label>
  );
}
