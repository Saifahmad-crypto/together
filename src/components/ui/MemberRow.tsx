import { UserPlus, Users, Shield, UsersOff } from 'lucide-react';
import { cn } from '@/lib/cn';

interface MemberRowProps {
  role: 'owner' | 'admin' | 'member';
  displayName: string;
  avatarUrl: string | null;
  avatarColor: string;
  joinedAt: string;
  isYou: boolean;
  onRoleChange: (newRole: 'owner' | 'admin' | 'member') => void;
  onRemove: () => void;
  canPromote: boolean;
  canRemove: boolean;
}

/** Single member row in the member list. */
export function MemberRow({ role, displayName, avatarUrl, avatarColor, joinedAt, isYou, onRoleChange, onRemove, canPromote, canRemove }: MemberRowProps) {
  const roleLabels: Record<'owner' | 'admin' | 'member', string> = {
    owner: 'Owner',
    admin: 'Admin',
    member: 'Member',
  };

  const roleClasses: Record<'owner' | 'admin' | 'member', string> = {
    owner: 'bg-accent-soft text-accent-strong',
    admin: 'bg-primary-soft text-primary',
    member: 'bg-surface-2 text-ink-2',
  };

  const roleBadgeClasses: Record<'owner' | 'admin' | 'member', string> = {
    owner: 'text-accent',
    admin: 'text-primary',
    member: 'text-ink-2',
  };

  return (
    <div className="flex items-center gap-3 py-3 border-b border-line first:pt-0 last:pb-0">
      <div className="size-8 rounded-full flex items-center justify-center shrink-0">
        {avatarUrl ? (
          <img
            src={avatarUrl}
            alt={displayName}
            className="size-7 rounded-full object-cover"
            loading="lazy"
          />
        ) : (
          <span className="size-7 rounded-full bg-avatar-color text-[10px] font-bold">{displayName.charAt(0).toUpperCase()}</span>
        )}
      </div>

      <div className="flex-1 min-w-0">
        <p className="truncate text-[13px] font-medium {isYou ? 'text-primary' : 'text-ink'}">
          {displayName}
        </p>
        <p className="text-[10px] text-ink-2">{joinedAt}</p>
      </div>

      <div className="size-3 rounded {roleClasses.role} flex items-center justify-center shrink-0">
        {role}
      </div>

      {!isYou && canRemove && (
        <button
          onClick={onRemove}
          className="rounded-md py-1 px-2 text-[10px] font-medium text-danger hover:bg-danger-soft hover:text-danger transition-colors"
          aria-label="Remove member"
        >
          Remove
        </button>
      )}

      {canPromote && role !== 'owner' && (
        <select
          onChange={(e) => onRoleChange(e.target.value as 'owner' | 'admin' | 'member')}
          className="rounded-md py-1 px-2 text-[10px] font-medium bg-surface border border-line select-none"
        >
          <option value="member">{roleLabels.member}</option>
          <option value="admin">{roleLabels.admin}</option>
          <option value="owner" disabled>{roleLabels.owner}</option>
        </select>
      )}
    </div>
  );
}