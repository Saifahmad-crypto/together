import { cn } from '@/lib/cn';

export type MemberRole = 'owner' | 'admin' | 'member' | 'guest';

interface MemberRowProps {
  role: MemberRole;
  displayName: string;
  avatarUrl: string | null;
  avatarColor: string;
  joinedAt: string;
  isYou: boolean;
  onRoleChange?: (newRole: MemberRole) => void;
  onRemove?: () => void;
  canPromote: boolean;
  canRemove: boolean;
}

const ROLE_LABELS: Record<MemberRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
  guest: 'Guest',
};

const ROLE_CLASSES: Record<MemberRole, string> = {
  owner: 'bg-accent-soft text-accent-strong',
  admin: 'bg-accent-soft text-accent-strong',
  member: 'bg-surface-2 text-ink-2',
  guest: 'border border-dashed border-line-strong bg-surface text-ink-3',
};

/** Single member row in the member list. */
export function MemberRow({
  role,
  displayName,
  avatarUrl,
  avatarColor,
  joinedAt,
  isYou,
  onRoleChange,
  onRemove,
  canPromote,
  canRemove,
}: MemberRowProps) {
  return (
    <div className="flex items-center gap-3 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex size-8 shrink-0 items-center justify-center rounded-full">
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className="size-7 rounded-full object-cover" loading="lazy" />
        ) : (
          <span
            className="flex size-7 items-center justify-center rounded-full text-[10px] font-bold text-white"
            style={{ backgroundColor: avatarColor || undefined }}
            aria-hidden
          >
            {displayName.charAt(0).toUpperCase()}
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <p className={cn('truncate text-[13px] font-medium', isYou ? 'text-accent-strong' : 'text-ink')}>
          {displayName}
          {isYou ? <span className="ml-1.5 text-[10px] font-normal text-ink-3">(you)</span> : null}
        </p>
        <p className="text-[11px] text-ink-3">{joinedAt}</p>
      </div>

      <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium', ROLE_CLASSES[role])}>
        {ROLE_LABELS[role]}
      </span>

      {!isYou && canRemove && onRemove ? (
        <button
          type="button"
          onClick={onRemove}
          className="shrink-0 rounded-md px-2 py-1 text-[11px] font-medium text-danger transition-colors hover:bg-danger-soft focus-visible:outline-2 focus-visible:outline-accent"
          aria-label={`Remove ${displayName}`}
        >
          Remove
        </button>
      ) : null}

      {canPromote && role !== 'owner' && role !== 'guest' && onRoleChange ? (
        <select
          value={role}
          onChange={(e) => onRoleChange(e.target.value as MemberRole)}
          className="shrink-0 rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-medium"
          aria-label={`Change role for ${displayName}`}
        >
          <option value="member">{ROLE_LABELS.member}</option>
          <option value="admin">{ROLE_LABELS.admin}</option>
        </select>
      ) : null}
    </div>
  );
}
