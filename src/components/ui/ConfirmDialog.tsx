import { useEffect, useState, type ReactNode } from 'react';
import { Dialog } from './Dialog';
import { Button } from './Button';
import { Field, Input } from './form';
import { FormBanner } from '@/components/auth/GoogleButton';

/**
 * Destructive-action confirmation. Optionally requires the visitor to type a
 * phrase (e.g. a room name or "DELETE") before the confirm button unlocks.
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  children,
  confirmLabel,
  confirmLabelBusy,
  tone = 'danger',
  requireText,
  requireLabel,
  requirePlaceholder,
  icon,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  title: string;
  description?: string;
  children?: ReactNode;
  confirmLabel: string;
  confirmLabelBusy?: string;
  tone?: 'danger' | 'primary';
  /** When set, the visitor must type this text (case-insensitive) to confirm. */
  requireText?: string;
  requireLabel?: string;
  requirePlaceholder?: string;
  icon?: ReactNode;
}) {
  const [typed, setTyped] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTyped('');
    setLoading(false);
    setError(null);
  }, [open]);

  const needsText = Boolean(requireText);
  const matches = !needsText || typed.trim().toLowerCase() === (requireText ?? '').trim().toLowerCase();

  async function handleConfirm() {
    if (!matches || loading) return;
    setLoading(true);
    setError(null);
    try {
      await onConfirm();
      setLoading(false);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.');
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} size="sm" dismissible={!loading}>
      {error ? <FormBanner>{error}</FormBanner> : null}

      {children ? <div className="mb-4 text-sm leading-relaxed text-ink-2">{children}</div> : null}

      {needsText ? (
        <Field
          label={requireLabel ?? `Type “${requireText}” to confirm`}
          htmlFor="confirm-dialog-input"
          className="mb-4"
          hint="This can’t be undone."
        >
          <Input
            id="confirm-dialog-input"
            type="text"
            autoComplete="off"
            placeholder={requirePlaceholder ?? requireText}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            data-autofocus
            disabled={loading}
          />
        </Field>
      ) : null}

      <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={onClose} disabled={loading} data-autofocus={needsText ? undefined : true}>
          Cancel
        </Button>
        <Button
          type="button"
          variant={tone === 'danger' ? 'danger' : 'primary'}
          onClick={() => void handleConfirm()}
          loading={loading}
          disabled={!matches}
          icon={!loading ? icon : undefined}
        >
          {loading ? (confirmLabelBusy ?? 'Working…') : confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
