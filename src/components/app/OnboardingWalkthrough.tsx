import { useState } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';

interface OnboardingStep {
  id: string;
  title: string;
  description: string;
}

const STEPS: OnboardingStep[] = [
  { id: 'welcome', title: 'Welcome to TOGETHER', description: 'Create your first room and start sharing files with friends.' },
  { id: 'create', title: 'Create a room', description: 'Set up a private room for you and your collaborators.' },
  { id: 'invite', title: 'Invite members', description: 'Share an invitation link or room code with friends.' },
  { id: 'share', title: 'Upload & share files', description: 'Drag and drop files, or use resumable upload for large ones.' },
  { id: 'chat', title: 'Chat & collaborate', description: 'Message in realtime and manage who can do what.' },
];

const STORAGE_KEY = 'together_onboarding_done';

/** Dismissible first-run walkthrough. Completion persists in localStorage only. */
export function OnboardingWalkthrough() {
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [completed, setCompleted] = useState<ReadonlySet<string>>(new Set());

  if (dismissed) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(STORAGE_KEY, '1');
    } catch {
      /* storage unavailable */
    }
    setDismissed(true);
  };

  const toggle = (id: string) => {
    setCompleted((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allDone = completed.size === STEPS.length;

  return (
    <div className="mx-auto max-w-2xl p-4 md:p-8">
      <div className="mb-6 grid grid-cols-5 gap-2" aria-label="Onboarding progress">
        {STEPS.map((step) => (
          <span
            key={step.id}
            className={cn('h-1.5 rounded-full', completed.has(step.id) ? 'bg-accent' : 'bg-line')}
            aria-hidden
          />
        ))}
      </div>
      <ol className="flex flex-col gap-2">
        {STEPS.map((step) => {
          const done = completed.has(step.id);
          return (
            <li key={step.id}>
              <button
                type="button"
                onClick={() => toggle(step.id)}
                aria-pressed={done}
                className="flex w-full items-start gap-3 rounded-xl border border-line bg-surface p-4 text-left transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span
                  className={cn(
                    'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border',
                    done ? 'border-accent bg-accent text-accent-ink' : 'border-line-strong text-transparent'
                  )}
                  aria-hidden
                >
                  <Check className="size-3" />
                </span>
                <span>
                  <span className="block text-[14px] font-medium text-ink">{step.title}</span>
                  <span className="mt-0.5 block text-[13px] text-ink-2">{step.description}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <button
        type="button"
        onClick={dismiss}
        className="mt-5 w-full rounded-full bg-ink py-2.5 text-sm font-medium text-bg transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-accent"
        aria-label={allDone ? 'Finish onboarding' : 'Skip onboarding'}
      >
        {allDone ? 'Finish' : 'Skip onboarding'}
      </button>
    </div>
  );
}
