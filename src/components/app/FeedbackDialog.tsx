import { useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Field, Input, Textarea } from '@/components/ui/form';
import { useToast } from '@/components/ui/Toast';
import { apiFetch, errorMessage } from '@/lib/api-client';
import { cn } from '@/lib/cn';

type FeedbackCategory = 'bug' | 'feature' | 'feedback';

const CATEGORIES: Array<{ value: FeedbackCategory; label: string; description: string }> = [
  { value: 'bug', label: 'Bug report', description: 'Something is broken or not working as expected' },
  { value: 'feature', label: 'Feature suggestion', description: 'A new feature or an improvement to an existing one' },
  { value: 'feedback', label: 'General feedback', description: 'Your experience with TOGETHER' },
];

interface FeedbackDialogProps {
  open: boolean;
  onClose: () => void;
}

/** In-app feedback dialog; submits to POST /api/feedback (rate-limited server-side). */
export function FeedbackDialog({ open, onClose }: FeedbackDialogProps) {
  const { toast } = useToast();
  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim() || !description.trim()) {
      setError('Add a short title and a description.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/feedback', {
        method: 'POST',
        body: { category, title: title.trim(), description: description.trim() },
      });
      toast({ tone: 'success', title: 'Feedback sent', description: 'Thank you — we read every report.' });
      setTitle('');
      setDescription('');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not send feedback. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Send feedback" description="Help us improve TOGETHER." dismissible={!submitting}>
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
        <div>
          <span className="mb-1.5 block text-[13px] font-medium text-ink" id="feedback-category-label">Category</span>
          <div className="flex flex-col gap-1.5" role="radiogroup" aria-labelledby="feedback-category-label">
            {CATEGORIES.map((cat) => {
              const selected = category === cat.value;
              return (
                <label
                  key={cat.value}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 transition-colors',
                    selected ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong'
                  )}
                >
                  <input
                    type="radio"
                    name="feedback-category"
                    value={cat.value}
                    checked={selected}
                    onChange={() => setCategory(cat.value)}
                    className="accent-[var(--accent)]"
                  />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-medium text-ink">{cat.label}</span>
                    <span className="block truncate text-[11px] text-ink-2">{cat.description}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        <Field label="Short title" htmlFor="feedback-title" error={error && !title.trim() ? 'Add a short title.' : undefined}>
          <Input
            id="feedback-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Upload fails on large files"
            maxLength={100}
            required
          />
        </Field>

        <Field
          label="Description"
          htmlFor="feedback-description"
          error={error && !description.trim() ? 'Add a short description.' : undefined}
          hint="What happened, what you expected, and steps to reproduce if you can."
        >
          <Textarea
            id="feedback-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={4}
            required
          />
        </Field>

        {error && title.trim() && description.trim() ? (
          <p role="alert" className="text-[12.5px] text-danger">{error}</p>
        ) : null}

        <div className="mt-1 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button type="submit" loading={submitting} icon={submitting ? <Loader2 className="size-4 animate-spin" aria-hidden /> : undefined}>
            {submitting ? 'Sending…' : 'Send feedback'}
          </Button>
        </div>
        <p className="text-[11px] leading-relaxed text-ink-3">
          No passwords, tokens or file contents are collected. Submissions are rate-limited per account.
        </p>
      </form>
    </Dialog>
  );
}
