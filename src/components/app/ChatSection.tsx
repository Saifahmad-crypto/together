import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Clock3, Send } from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api-client';
import { loadMessages, reportTyping, sendMessage, subscribeMessages, subscribeTyping, type Message } from '@/lib/api/chat';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/form';
import { useToast } from '@/components/ui/Toast';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { AvatarColor } from '@/lib/types';

interface ChatSectionProps {
  roomId: string;
  isMember: boolean;
  /** Current user's id, used to align own messages. */
  currentUserId?: string;
}

interface ChatMessage extends Message {
  isYou: boolean;
  profileName: string | null;
  avatarUrl: string | null;
  avatarColor: AvatarColor;
}

function toChatMessage(m: Message, currentUserId: string | undefined): ChatMessage {
  return {
    ...m,
    isYou: currentUserId ? m.senderId === currentUserId : false,
    profileName: m.profileName ?? null,
    avatarUrl: m.avatarUrl ?? null,
    avatarColor: m.avatarColor ?? 'ember',
  };
}

/**
 * Room chat: loads history via the server API, subscribes to Realtime
 * inserts, shows typing broadcasts, and sends through POST /api/chat
 * (membership verified server-side). Read-only when isMember is false.
 */
export function ChatSection({ roomId, isMember, currentUserId }: ChatSectionProps) {
  const { toast } = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [typingUsers, setTypingUsers] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const typingTimer = useRef<number | null>(null);

  useEffect(() => {
    if (!roomId) return;
    let cancelled = false;
    loadMessages(roomId)
      .then(({ messages: loaded }) => {
        if (cancelled) return;
        setMessages(loaded.map((m) => toChatMessage(m, currentUserId)));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        toast({ tone: 'error', title: 'Failed to load messages', description: errorMessage(err, 'Please try again.') });
      });
    return () => { cancelled = true; };
  }, [roomId, currentUserId, toast]);

  useEffect(() => {
    if (!roomId) return;
    const unsubscribe = subscribeMessages(roomId, (newMessage) => {
      setMessages((prev) => {
        if (prev.some((m) => m.id === newMessage.id)) return prev;
        const mapped = toChatMessage(newMessage, currentUserId);
        return [...prev, mapped].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-200);
      });
    });
    return unsubscribe;
  }, [roomId, currentUserId]);

  useEffect(() => {
    if (!roomId || !isMember) return;
    const unsubscribe = subscribeTyping(roomId, (typing) => {
      setTypingUsers((prev) => {
        const next = new Set(prev);
        if (typing.userId === currentUserId) return prev;
        if (typing.isTyping) next.add(typing.userId);
        else next.delete(typing.userId);
        return next;
      });
    });
    return unsubscribe;
  }, [roomId, isMember, currentUserId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  const onSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const text = input.trim();
      if (!text) {
        setFormError('Messages cannot be empty.');
        return;
      }
      setFormError(null);
      setSending(true);
      try {
        const sent = await sendMessage({ roomId, content: text });
        setMessages((prev) => {
          if (prev.some((m) => m.id === sent.id)) return prev;
          return [...prev, toChatMessage(sent, currentUserId)].slice(-200);
        });
        setInput('');
      } catch (err) {
        setFormError(errorMessage(err, 'Failed to send message. Please try again.'));
      } finally {
        setSending(false);
      }
    },
    [input, roomId, currentUserId]
  );

  const handleTyping = (value: string) => {
    setInput(value);
    if (!isMember) return;
    if (typingTimer.current) window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(() => {
      void reportTyping(roomId, value.trim().length > 0).catch(() => undefined);
    }, 600);
  };

  return (
    <div className="space-y-4">
      <div ref={scrollRef} className="h-[360px] space-y-2 overflow-y-auto p-1" aria-live="polite" aria-label="Chat messages">
        {typingUsers.size > 0 ? (
          <p className="flex items-center gap-2 text-[12px] text-ink-2">
            <Clock3 className="size-3.5 text-ink-3" aria-hidden />
            {typingUsers.size === 1 ? 'Someone is typing…' : `${typingUsers.size} people are typing…`}
          </p>
        ) : null}

        {messages.length === 0 ? (
          <p className="rounded-2xl bg-surface-2/60 px-4 py-6 text-center text-[12px] text-ink-2">
            No messages yet. Be the first to say hello!
          </p>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={cn('flex items-start gap-2.5', msg.isYou && 'flex-row-reverse')}>
              <Avatar name={msg.profileName ?? 'Member'} avatarUrl={msg.avatarUrl} color={msg.avatarColor} size="sm" />
              <div
                className={cn(
                  'max-w-[80%] rounded-2xl px-3.5 py-2',
                  msg.isYou ? 'bg-accent-soft text-ink' : 'bg-surface-2 text-ink'
                )}
              >
                <p className="text-[13px] font-medium leading-tight">
                  {msg.isYou ? 'You' : (msg.profileName || 'Member')}
                </p>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed">{msg.content}</p>
                <p className="mt-1 text-[10px] text-ink-3">{relativeTime(msg.createdAt)}</p>
              </div>
            </div>
          ))
        )}
      </div>

      {formError ? (
        <p role="alert" className="text-[12.5px] text-danger">{formError}</p>
      ) : null}

      <form onSubmit={onSubmit} className="flex gap-2 border-t border-line pt-3">
        <Input
          value={input}
          onChange={(e) => handleTyping(e.target.value)}
          placeholder={isMember ? 'Type a message…' : 'You need to be a member to chat'}
          disabled={!isMember || sending}
          autoComplete="off"
          aria-label="Type a message"
          className="flex-1"
        />
        <Button type="submit" disabled={!isMember || sending || !input.trim()} icon={<Send className="size-4" aria-hidden />}>
          Send
        </Button>
      </form>
    </div>
  );
}
