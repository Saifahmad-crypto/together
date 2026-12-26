import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, errorMessage } from '@/lib/api-client';
import { sendMessage, loadMessages, subscribeMessages, reportTyping } from '@/lib/api/chat';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/form';
import { useToast } from '@/components/ui/Toast';
import { formatDate, relativeTime } from '@/lib/format';

interface ChatMessage {
  id: string;
  senderId: string;
  content: string;
  createdAt: string;
  isYou: boolean;
  profileName: string | null;
  avatarUrl: string | null;
}

/** Props for the ChatSection component. */
interface ChatSectionProps {
  roomId: string;
  isMember: boolean; // whether the current user is a member of the room
}

/**
 * A self-contained chat section for a room.
 * - Fetches message history on mount.
 * - Subscribes to real-time messages via Supabase Realtime.
 * - Sends messages with Enter (shift+Enter for newline).
 * - Shows typing indicators for other members.
 * - Prevents empty and duplicate messages.
 */
export function ChatSection({ roomId, isMember }: ChatSectionProps) {
  const { toast } = useToast();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [typingUsers, setTypingUsers] = useState<Set<string>>(new Set());
  const [isTyping, setIsTyping] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const lastMessageRef = useRef<ChatMessage | null>(null);
  const suppressScrollRef = useRef(false);

  // Set the global Supabase client for the api/chat.ts module
  useEffect(() => {
    // @ts-expect-error - setting global for cross-module access
    globalThis.__supabase = globalThis.__supabase || (async () => {
      // In a real Astro+Supabase setup, we'd import the client here.
      // For now, we rely on the Realtime channel subscribing via the
      // already-authenticated session (cookies are sent automatically with credentials: 'same-origin').
      // The actual client import would be:
      // import { createClient } from '@supabase/supabase-js';
      // return createClient(
      //   import.meta.env.PUBLIC_SUPABASE_URL,
      //   import.meta.env.PUBLIC_SUPABASE_ANON_KEY
      // );
      return null;
    })();
  }, []);

  // Load message history on mount
  useEffect(() => {
    if (!roomId) return;
    loadMessages(roomId)
      .then(({ messages, hasMore }) => {
        // Messages from the API are newest-first; reverse to oldest-first for display
        setMessages(messages.reverse());
        lastMessageRef.current = messages.length > 0 ? messages[messages.length - 1] : null;
        suppressScrollRef.current = !hasMore;
      })
      .catch((err) => {
        console.error('[chat] failed to load messages:', err);
        toast({
          tone: 'error',
          title: 'Failed to load messages',
          description: errorMessage(err, 'Please try again.'),
        });
      });
  }, [roomId]);

  // Subscribe to real-time new messages
  useEffect(() => {
    if (!roomId) return;
    const unsubscribe = subscribeMessages(roomId, (newMessage) => {
      // Avoid duplicates: skip if we already have this message ID
      if (messages.some((m) => m.id === newMessage.id)) return;

      setMessages((prev) => {
        const newMessages = [...prev, newMessage].sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
        // Keep only the last 200 messages to prevent memory issues
        return newMessages.slice(-200);
      });

      // Scroll down automatically unless the user is reading older messages
      if (!suppressScrollRef.current) {
        suppressScrollRef.current = false;
        window.dispatchEvent(new Event('scroll'));
      }
    });

    return () => {
      unsubscribe();
    };
  }, [roomId, messages]);

  // Handle typing indicator subscriptions
  useEffect(() => {
    if (!roomId || !isMember) return;
    const unsubscribeTyping = subscribeTyping(roomId, (typingInfo) => {
      setTypingUsers((prev) => {
        const next = new Set(prev);
        if (typingInfo.isTyping) {
          next.add(typingInfo.userId);
        } else {
          next.delete(typingInfo.userId);
        }
        return next;
      });
    });
    return () => {
      unsubscribeTyping();
    };
  }, [roomId, isMember]);

  // Send message on Enter (Shift+Enter for newline)
  const onSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      const text = input.trim();
      if (!text) {
        setFormError('Messages cannot be empty.');
        return;
      }
      if (text === lastMessageRef?.content) {
        setFormError('Duplicate messages are not allowed.');
        return;
      }
      setFormError(null);
      setIsTyping(false);
      setTypingUsers(new Set());

      try {
        const sent = await sendMessage({ roomId, content: text });
        setMessages((prev) => {
          const updated = [...prev, {
            id: sent.id,
            senderId: sent.senderId,
            content: sent.content,
            createdAt: sent.createdAt,
            isYou: sent.senderId === globalThis.__userId ?? '',
            profileName: null,
            avatarUrl: null,
          }];
          // Keep only the last 200 messages
          return updated.slice(-200);
        });
        setInput('');

        // Update the last message ref
        setMessages((prev) => {
          const arr = [...prev].sort(
            (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          );
          const last = arr[arr.length - 1];
          lastMessageRef.current = last;
          return arr;
        });
      } catch (err) {
        setFormError(errorMessage(err, 'Failed to send message. Please try again.'));
      }
    },
    [input, roomId, lastMessageRef?.content, toast]
  );

  // Report typing status with debouncing (1.5s throttle)
  useEffect(() => {
    const timeoutRef = setTimeout(() => {
      reportTyping(roomId, isTyping).catch(console.warn);
      setIsTyping(false);
    }, 1500);

    return () => clearTimeout(timeoutRef);
  }, [isTyping, roomId]);

  // Update typing state while user is typing (with debounce)
  useEffect(() => {
    if (!isMember || !roomId) return;
    setIsTyping(true);
    setTypingUsers(new Set());

    const timeoutRef = setTimeout(() => {
      // If user is still typing after 1s, report; otherwise the 1.5s reportTyping
      // will handle it. We just set the local state here for immediate UI feedback.
      setIsTyping(true);
    }, 100);

    return () => clearTimeout(timeoutRef);
  }, [isTyping, roomId]);

  return (
    <div className="space-y-6">
      {/* Chat messages area */}
      <div className="flex-1 h-[400px] overflow-y-auto space-y-2 p-2 last:pt-0">
        {/* Typing indicator */}
        {typingUsers.size > 0 && (
          <div className="flex items-center gap-2 text-[12px] text-ink-2">
            <Clock3 className="size-3.5 text-ink-3" aria-hidden />
            {typingUsers.size === 1 ? (
              <span className="truncate">
                {typingUsers.has(globalThis.__userId ?? '') ? 'You' : 'Someone'} is typing…
              </span>
            ) : (
              <span className="truncate">
                {typingUsers.size} {typingUsers.size === 2 ? 'people' : 'people'} are typing…
              </span>
            )}
          </div>
        )}

        {/* Messages list */}
        {messages.length === 0 && !isTyping ? (
          <p className="text-[12px] text-ink-2 text-center rounded-2xl bg-surface-2/60 px-4 py-6">
            No messages yet. Be the first to say hello!
          </p>
        ) : (
          <div className="space-y-1.5 max-h-[300px] overflow-y-auto ps-2">
            {messages.map((msg) => {
              const isYou = msg.isYou;
              const time = relativeTime(new Date(msg.createdAt));
              return (
                <div
                  key={msg.id}
                  className={`flex items-start gap-3 ${
                    isYou ? 'justify-end' : ''
                  }`}
                >
                  {/* Avatar */}
                  <Avatar
                    name={msg.profileName ?? 'Anonymous'}
                    avatarUrl={msg.avatarUrl}
                    color={isYou ? 'sky' : 'indigo'}
                    size="sm"
                  />

                  {/* Message bubble */}
                  <div className={`
                    max-w-full rounded-2xl padding px-4 py-2 ${
                      isYou ? 'text-right' : ''
                    } bg-primary-soft text-ink ${
                      isYou ? 'text-ink' : 'text-ink-2'
                    }`}
                  >
                    <div className="text-[13px] font-medium">{msg.profileName || 'Anonymous'}</div>
                    <div className="mt-1 text-[13px] leading-relaxed">{msg.content}</div>
                    <div className="text-[10px] mt-1">{time}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Scroll to bottom indicator when at bottom */}
        {!suppressScrollRef.current && messages.length > 0 && (
          <p className="text-[10px] text-ink-2 text-center">
            Scroll to bottom to read newer messages
          </p>
        )}
      </div>

      {/* Message input area */}
      <form onSubmit={onSubmit} className="flex gap-2 p-2 border-t border-line bg-surface">
        <Input
          placeholder="Type a message…
          {isMember && 'Press Enter to send, Shift+Enter for new line'}"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={!isMember}
          minRows={1}
          maxRows={4}
          autoComplete="off"
        />
        <Button type="submit" disabled={!isMember || !input.trim()}>
          {isTyping ? 'Sending…' : 'Send'}
        </Button>
      </form>
    </div>
  );
}