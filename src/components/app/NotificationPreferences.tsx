import { useCallback, useEffect, useState } from 'react';
import { Activity, Mail, MessageCircle, Upload } from 'lucide-react';
import { Toggle } from '@/components/ui/Toggle';
import { useToast } from '@/components/ui/Toast';

type PreferenceKey = 'room_invite' | 'new_message' | 'member_activity' | 'file_activity';
type Preferences = Record<PreferenceKey, boolean>;

const DEFAULTS: Preferences = {
  room_invite: true,
  new_message: true,
  member_activity: true,
  file_activity: true,
};

const CATEGORIES: Array<{ key: PreferenceKey; label: string; description: string; icon: typeof Mail }> = [
  { key: 'room_invite', label: 'Room invitations', description: 'Notify when you are invited to a room', icon: Mail },
  { key: 'new_message', label: 'New messages', description: 'Notify when someone posts a new message', icon: MessageCircle },
  { key: 'member_activity', label: 'Member activity', description: 'Notify when members join or leave rooms', icon: Activity },
  { key: 'file_activity', label: 'File activity', description: 'Notify when files are uploaded or deleted', icon: Upload },
];

function normalize(raw: unknown): Preferences {
  const out: Preferences = { ...DEFAULTS };
  if (raw && typeof raw === 'object') {
    for (const key of Object.keys(DEFAULTS) as PreferenceKey[]) {
      const v = (raw as Record<string, unknown>)[key];
      if (typeof v === 'boolean') out[key] = v;
    }
  }
  return out;
}

/** Notification preferences, persisted via /api/user/preferences. */
export function NotificationPreferences() {
  const { toast } = useToast();
  const [preferences, setPreferences] = useState<Preferences>(DEFAULTS);
  const [savingKey, setSavingKey] = useState<PreferenceKey | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/user/preferences', { credentials: 'same-origin' });
        if (!res.ok) return;
        const payload = (await res.json()) as { data?: { preferences?: unknown } };
        if (!cancelled) setPreferences(normalize(payload.data?.preferences));
      } catch {
        /* keep defaults */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const update = useCallback(
    async (key: PreferenceKey, value: boolean) => {
      const next: Preferences = { ...preferences, [key]: value };
      setPreferences(next);
      setSavingKey(key);
      try {
        const res = await fetch('/api/user/preferences', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ preferences: next }),
        });
        if (!res.ok) throw new Error('Failed to save preferences');
        const payload = (await res.json()) as { data?: { preferences?: unknown } };
        setPreferences(normalize(payload.data?.preferences ?? next));
        toast({ tone: 'success', title: 'Preferences saved', description: 'Your notification preferences have been updated.' });
      } catch {
        setPreferences(preferences);
        toast({ tone: 'error', title: 'Failed to save preferences', description: 'Please try again.' });
      } finally {
        setSavingKey(null);
      }
    },
    [preferences, toast]
  );

  return (
    <section aria-label="Notification preferences" className="space-y-4">
      <p className="text-[12px] font-medium uppercase tracking-wider text-ink-2">Notification preferences</p>
      {CATEGORIES.map((cat) => {
        const Icon = cat.icon;
        return (
          <div key={cat.key} className="flex items-start gap-3">
            <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-ink-3">
              <Icon className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-ink">{cat.label}</p>
              <p className="text-[12px] text-ink-2">{cat.description}</p>
            </div>
            <Toggle
              checked={preferences[cat.key]}
              disabled={savingKey === cat.key}
              label={cat.label}
              onCheckedChange={(val) => void update(cat.key, val)}
            />
          </div>
        );
      })}
    </section>
  );
}
