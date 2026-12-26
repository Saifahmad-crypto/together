import { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CornerDownLeft, FolderOpen, LayoutDashboard, Plus, Search, Settings, UserPlus } from 'lucide-react';
import { cn } from '@/lib/cn';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNewRoom: () => void;
}

interface Command {
  id: string;
  label: string;
  hint: string;
  icon: typeof LayoutDashboard;
  run: () => void;
}

export function CommandPalette({ open, onClose, onNewRoom }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useMemo<Command[]>(
    () => [
      { id: 'dashboard', label: 'Go to Dashboard', hint: 'Your overview', icon: LayoutDashboard, run: () => window.location.assign('/dashboard') },
      { id: 'rooms', label: 'Go to My rooms', hint: 'Rooms you own or joined', icon: FolderOpen, run: () => window.location.assign('/rooms') },
      { id: 'join', label: 'Join a room', hint: 'Enter a code or invitation link', icon: UserPlus, run: () => window.location.assign('/join') },
      { id: 'notifications', label: 'Open Notifications', hint: 'Invitations and room activity', icon: Bell, run: () => window.location.assign('/notifications') },
      { id: 'settings', label: 'Open Settings', hint: 'Profile and account', icon: Settings, run: () => window.location.assign('/settings') },
      { id: 'new', label: 'Create a new room', hint: 'Name it and invite people', icon: Plus, run: onNewRoom },
    ],
    [onNewRoom]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) => `${c.label} ${c.hint}`.toLowerCase().includes(q));
  }, [commands, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]);

  useEffect(() => setActiveIndex(0), [query]);

  if (!open) return null;

  const choose = (cmd: Command) => {
    onClose();
    cmd.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(0, filtered.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const cmd = filtered[activeIndex];
      if (cmd) choose(cmd);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Command palette">
      <div className="absolute inset-0 animate-fade bg-black/50 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div className="relative w-full max-w-lg animate-scale-in overflow-hidden rounded-xl border border-line bg-surface shadow-xl" onKeyDown={onKeyDown}>
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="size-4 shrink-0 text-ink-3" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search actions…"
            aria-label="Search actions"
            className="h-12 w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-3"
          />
          <kbd className="shrink-0 rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-ink-3">esc</kbd>
        </div>
        <ul role="listbox" aria-label="Actions" className="max-h-80 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-[13px] text-ink-3">No matching actions</li>
          ) : (
            filtered.map((cmd, i) => {
              const Icon = cmd.icon;
              const active = i === activeIndex;
              return (
                <li key={cmd.id} role="option" aria-selected={active}>
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => choose(cmd)}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
                      active ? 'bg-accent-soft text-ink' : 'text-ink-2'
                    )}
                  >
                    <Icon className={cn('size-4 shrink-0', active ? 'text-accent' : 'text-ink-3')} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{cmd.label}</span>
                      <span className="block truncate text-[11px] text-ink-3">{cmd.hint}</span>
                    </span>
                    {active ? <CornerDownLeft className="size-3.5 shrink-0 text-ink-3" aria-hidden /> : null}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </div>
  );
}
