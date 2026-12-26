import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Loader2, X } from 'lucide-react';
import { Toggle } from '@/components/ui/Toggle';
import { Toast, useToast } from '@/components/ui/Toast';
import { MemberRow } from '@/components/ui/MemberRow';

interface Member {
  role: 'owner' | 'admin' | 'member';
  displayName: string;
  avatarUrl: string | null;
  avatarColor: string;
  joinedAt: string;
  isYou: boolean;
}

interface MembersViewProps {
  roomId: string;
}

export function MembersView({ roomId }: MembersViewProps) {
  const { toast } = useToast();
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showRemoveDialog, setShowRemoveDialog] = useState<{ userId: string; userName: string } | null>(null);
  const [newRole, setNewRole] = useState<'owner' | 'admin' | 'member'>('member');

  // Load members
  useEffect(() => {
    loadMembers();
  }, []);

  const loadMembers = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${roomId}/members`, {
        credentials: 'same-origin',
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error ?? 'Failed to load members');
      }

      const data = await res.json();
      setMembers(data.members ?? []);
    } catch (err: any) {
      console.error('[members] failed to load:', err);
      setError(err?.message ?? 'Failed to load members');
      toast({
        tone: 'error',
        title: 'Failed to load members',
        description: 'Please try again.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleRoleChange = async (userId: string, newRole: 'owner' | 'admin' | 'member') => {
    try {
      await fetch(`/api/rooms/${roomId}/members/${userId}/role`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ role: newRole }),
      });
      setMembers(
        members.map((m) => (m.isYou ? { ...m, role: newRole } : m))
      );
      toast({
        tone: 'success',
        title: 'Role updated',
        description: 'Member role has been updated.',
      });
    } catch (err: any) {
      console.error('[members] failed to change role:', err);
      toast({
        tone: 'error',
        title: 'Failed to update role',
        description: err?.message ?? 'Please try again.',
      });
    }
  };

  const handleRemoveMember = async (userId: string, userName: string) => {
    setShowRemoveDialog({ userId, userName });
  };

  const confirmRemoveMember = async () => {
    if (!showRemoveDialog) return;
    try {
      await fetch(`/api/rooms/${roomId}/members/${showRemoveDialog.userId}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      setMembers(members.filter((m) => !m.isYou));
      setShowRemoveDialog(null);
      toast({
        tone: 'success',
        title: 'Member removed',
        description: 'The member has been removed from the room.',
      });
    } catch (err: any) {
      console.error('[members] failed to remove member:', err);
      toast({
        tone: 'error',
        title: 'Failed to remove member',
        description: err?.message ?? 'Please try again.',
      });
    } finally {
      setShowRemoveDialog(null);
    }
  };

  if (loading) {
    return (
      <div className="py-8 text-center">
        <Loader2 className="size-4 mx-auto mb-2 animate-spin" aria-hidden />
        <p className="text-[12px] text-ink-2">Loading members…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="py-8 text-center text-danger">
        <X className="size-4 mx-auto mb-2" aria-hidden />
        <p className="text-[12px] text-danger">{error}</p>
      </div>
    );
  }

  if (members.length === 0) {
    return (
      <div className="py-8 text-center text-ink-2">
        <X className="size-4 mx-auto mb-2" aria-hidden />
        <p>No members yet</p>
      </div>
    );
  }

  return (
    <div className="space-y-3 max-h-[500px] overflow-y-auto">
      {members.map((member) => (
        <MemberRow
          key={member.isYou ? 'you' : member.displayName}
          role={member.role}
          displayName={member.displayName}
          avatarUrl={member.avatarUrl}
          avatarColor={member.avatarColor}
          joinedAt={member.joinedAt}
          isYou={member.isYou}
          canPromote={member.role === 'owner' || member.role === 'admin'}
          canRemove={member.role !== 'owner' && !member.isYou}
          onRoleChange={(newRole) => handleRoleChange(member.isYou ? 'current-user' : '', newRole)}
          onRemove={() => handleRemoveMember(member.isYou ? 'current-user' : '', member.displayName)}
        />
      ))}
    </div>
  );
}