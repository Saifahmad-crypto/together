import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Field, Input, Textarea } from '@/components/ui/form';
import { FormBanner } from '@/components/auth/GoogleButton';
import { apiFetch, errorMessage } from '@/lib/api-client';
import type { CreatedRoomResult } from '@/lib/types';

/**
 * Creates a room and takes the visitor straight into it. Shared by the app
 * shell and the dashboard. The room code and invitation link are generated
 * entirely on the server.
 */
export function CreateRoomDialog({
  open,
  onClose,
  onCreated,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  onCreated?: (result: CreatedRoomResult) => void;
  onError?: (message: string) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; description?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName('');
    setDescription('');
    setFieldErrors({});
    setFormError(null);
    setLoading(false);
  }, [open]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const errors: { name?: string; description?: string } = {};
    if (!name.trim()) errors.name = 'Give your room a name.';
    else if (name.trim().length > 80) errors.name = 'Room names can be up to 80 characters.';
    if (description.trim().length > 280) errors.description = 'Descriptions can be up to 280 characters.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setLoading(true);
    try {
      const result = await apiFetch<CreatedRoomResult>('/api/rooms', {
        method: 'POST',
        body: { name: name.trim(), description: description.trim() || null },
      });
      if (onCreated) {
        onCreated(result);
        setLoading(false);
      } else {
        window.location.assign(`/rooms/${result.room.id}?created=1`);
      }
    } catch (error) {
      const message = errorMessage(error, 'We couldn’t create the room. Please try again.');
      if (/sign in/i.test(message)) {
        window.location.assign('/login');
        return;
      }
      setFormError(message);
      onError?.(message);
      setLoading(false);
    }
  }

  const nameLeft = 80 - name.length;
  const descriptionLeft = 280 - description.length;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Create a room"
      description="Give it a name people will recognise. We’ll generate a private room with its own code and invitation link."
      dismissible={!loading}
    >
      {formError ? <FormBanner>{formError}</FormBanner> : null}

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field label="Room name" htmlFor="create-room-name" error={fieldErrors.name}>
          <Input
            id="create-room-name"
            name="name"
            type="text"
            placeholder="e.g. Weekend in Lisbon"
            maxLength={90}
            value={name}
            onChange={(event) => setName(event.target.value)}
            invalid={Boolean(fieldErrors.name)}
            data-autofocus
            autoComplete="off"
            required
          />
          <div className="flex justify-end">
            <span className={nameLeft < 0 ? 'text-[11px] text-danger' : 'text-[11px] text-ink-3'}>{nameLeft} left</span>
          </div>
        </Field>

        <Field
          label="Description"
          htmlFor="create-room-description"
          optional
          error={fieldErrors.description}
          hint="A line of context helps people know they’re in the right place."
        >
          <Textarea
            id="create-room-description"
            name="description"
            placeholder="What is this room for?"
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            invalid={Boolean(fieldErrors.description)}
          />
          <div className="flex justify-end">
            <span className={descriptionLeft < 0 ? 'text-[11px] text-danger' : 'text-[11px] text-ink-3'}>{descriptionLeft} left</span>
          </div>
        </Field>

        <div className="mt-2 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button type="submit" loading={loading} icon={loading ? undefined : <Sparkles className="size-4" />} iconRight={loading ? undefined : <ArrowRight className="size-4" />}>
            {loading ? 'Creating room…' : 'Create room'}
          </Button>
        </div>
        <p className="text-[12px] leading-relaxed text-ink-3">
          New rooms are private by default. Only people you invite can open them.
        </p>
      </form>
    </Dialog>
  );
}
