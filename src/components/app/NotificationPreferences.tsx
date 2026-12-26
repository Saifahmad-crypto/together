import { useCallback, useState } from 'react';
import { API_ROUTES } from '@/lib/routes';
import { ApiRequestError, apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/form';
import { Toggle } from '@/components/ui/Toggle';
import { Toast, useToast } from '@/components/ui/Toast';
import { ShieldCheck, Mail, Users, Upload, MessageCircle, Activity } from 'lucide-react';

interface NotificationPreference {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
}

interface NotificationPreferencesProps {
  profile: any;
}

/** Notification preferences UI component. */
export function NotificationPreferences({ profile }: NotificationPreferencesProps) {
  const { toast } = useToast();
  const [preferences, setPreferences] = useState<Record<string, boolean>>(() => {
    // Initialize from profile or defaults
    const defaults: Record<string, boolean> = {
      room_invite: true,
      new_message: true,
      member_activity: true,
      file_activity: true,
    };
    return profile?.notification_preferences ?? defaults;
  });

  const categories: NotificationPreference[] = [
    { key: 'room_invite', label: 'Room invitations', description: 'Notify when you are invited to a room', enabled: false },
    { key: 'new_message', label: 'New messages', description: 'Notify when someone posts a new message', enabled: false },
    { key: 'member_activity', label: 'Member activity', description: 'Notify when members join or leave rooms', enabled: false },
    { key: 'file_activity', label: 'File activity', description: 'Notify when files are uploaded or deleted', enabled: false },
  ];

  const loadPreferences = useCallback(async () => {
    try {
      const res = await fetch(`/api/user/preferences`, {
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error('Failed to load preferences');
      const data = await res.json();
      setPreferences(data.preferences ?? {
        room_invite: true,
        new_message: true,
        member_activity: true,
        file_activity: true,
      });
    } catch (err) {
      console.error('[notifications] failed to load preferences:', err);
    }
  }, []);

  const savePreferences = useCallback(async (newPrefs: Record<string, boolean>) => {
    try {
      const res = await fetch('/api/user/preferences', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ preferences: newPrefs }),
      });
      if (!res.ok) throw new Error('Failed to save preferences');
      const data = await res.json();
      setPreferences(data.preferences ?? newPrefs);
      toast({
        tone: 'success',
        title: 'Preferences saved',
        description: 'Your notification preferences have been updated.',
      });
    } catch (err) {
      console.error('[notifications] failed to save preferences:', err);
      toast({
        tone: 'error',
        title: 'Failed to save preferences',
        description: 'Please try again.',
      });
    }
  }, [toast]);

  useEffect(() => {
    loadPreferences();
  }, [loadPreferences]);

  return (
    <div className="space-y-6">
      <p className="text-[12px] text-ink-2 uppercase tracking-wider">Notification preferences</p>

      {categories.map((cat) => (
        <div key={cat.key} className="flex items-start gap-3">
          <div className="size-4 rounded bg-surface flex items-center justify-center shrink-0">
            {cat.key === 'room_invite' && <Mail className="size-2.5" aria-hidden />}
            {cat.key === 'new_message' && <MessageCircle className="size-2.5" aria-hidden />}
            {cat.key === 'member_activity' && <Users className="size-2.5" aria-hidden />}
            {cat.key === 'file_activity' && <Upload className="size-2.5" aria-hidden />}
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-baseline gap-2">
              <span className={cn('text-[13px] font-medium', preferences[cat.key] ? 'text-primary' : 'text-ink-2')}>
                {cat.label}
              </span>
              <span className={cn('text-[11px] text-ink-2', preferences[cat.key] ? '' : '/')}>
                {cat.description}
              </span>
            </div>
          </div>

          <Toggle
            checked={preferences[cat.key]}
            onCheckedChange={(val) => {
              const newPrefs = { ...preferences };
              newPrefs[cat.key] = val;
              setPreferences(newPrefs);
              savePreferences(newPrefs);
            }}
          />
        </div>
      ))}
    </div>
  );
}