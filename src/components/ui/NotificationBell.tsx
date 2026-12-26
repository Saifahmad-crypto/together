import { Bell } from 'lucide-react';
import { cn } from '@/lib/cn';

interface NotificationBellProps {
  unreadCount: number;
  onClick: () => void;
  className?: string;
}

/** Floating bell button with unread count badge. */
export function NotificationBell({ unreadCount, onClick, className }: NotificationBellProps) {
  return (
    <button
      aria-label="Notifications"
      onClick={onClick}
      className={cn(
        'relative flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-soft px-3 text-[10px] font-medium text-primary-600 hover:bg-primary-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-600',
        className,
      )}
    >
      <Bell className="size-4 shrink-0" aria-hidden />
      {unreadCount > 0 && (
        <span
          className={cn(
            'absolute -top-0.5 -right-0.5 rounded-full bg-primary text-xs font-bold text-white w-4 h-4 flex items-center justify-center',
            unreadCount > 99 ? '+99' : `+${unreadCount}`,
          )}
        />
      )}
    </button>
  );
}