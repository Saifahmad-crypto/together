import { useEffect, useState, type ReactNode } from 'react';
import {
  ChevronRight,
  FolderOpen,
  LayoutDashboard,
  LogOut,
  MailWarning,
  Menu,
  Plus,
  Search,
  Settings,
  Bell,
  UserPlus,
  X,
} from 'lucide-react';
import { Logo } from '@/components/ui/Logo';
import { Avatar } from '@/components/ui/Avatar';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { CreateRoomDialog } from './CreateRoomDialog';
import { CommandPalette } from '@/components/ui/CommandPalette';
import { cn } from '@/lib/cn';
import type { AvatarColor } from '@/lib/types';

export type ShellSection = 'dashboard' | 'rooms' | 'join' | 'settings' | 'notifications';

export interface ShellUser {
  displayName: string;
  email: string;
  emailVerified: boolean;
  avatarUrl: string | null;
  avatarColor: AvatarColor;
}

const NAV: Array<{ section: ShellSection; href: string; label: string; icon: typeof LayoutDashboard; hint: string }> = [
  { section: 'dashboard', href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, hint: 'Your overview' },
  { section: 'rooms', href: '/rooms', label: 'My rooms', icon: FolderOpen, hint: 'Rooms you own or joined' },
  { section: 'join', href: '/join', label: 'Join a room', icon: UserPlus, hint: 'Enter a code or invitation link' },
  { section: 'notifications', href: '/notifications', label: 'Notifications', icon: Bell, hint: 'Invitations and room activity' },
  { section: 'settings', href: '/settings', label: 'Settings', icon: Settings, hint: 'Profile and account' },
];

function SidebarContent({
  active,
  user,
  onNavigate,
  onNewRoom,
  onOpenPalette,
}: {
  active: ShellSection;
  user: ShellUser;
  onNavigate?: () => void;
  onNewRoom: () => void;
  onOpenPalette: () => void;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-5 pt-6">
        <Logo href="/dashboard" onClick={onNavigate} />
      </div>

      <div className="px-4 pt-6">
        <button
          type="button"
          onClick={onNewRoom}
          className="group flex h-11 w-full items-center justify-center gap-2 rounded-full bg-accent px-5 text-sm font-medium text-accent-ink shadow-[0_14px_30px_-16px_var(--accent)] transition-all duration-200 hover:bg-accent-strong active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Plus className="size-4 transition-transform duration-300 group-hover:rotate-90" aria-hidden />
          New room
        </button>
        <button
          type="button"
          onClick={onOpenPalette}
          className="mt-2 flex h-10 w-full items-center gap-2 rounded-full border border-line bg-surface px-4 text-[13px] text-ink-3 transition-colors hover:border-line-strong hover:text-ink-2 focus-visible:outline-2 focus-visible:outline-accent"
          aria-label="Open command palette"
        >
          <Search className="size-3.5" aria-hidden />
          <span className="flex-1 text-left">Jump to…</span>
          <kbd className="rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[10px]">Ctrl K</kbd>
        </button>
      </div>

      <nav aria-label="App" className="mt-6 flex-1 overflow-y-auto px-3">
        <p className="eyebrow px-3 pb-2 text-[10px]">Workspace</p>
        <ul className="flex flex-col gap-1">
          {NAV.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.section;
            return (
              <li key={item.section}>
                <a
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={isActive ? 'page' : undefined}
                  className={cn(
                    'group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-accent',
                    isActive
                      ? 'bg-surface text-ink shadow-[0_1px_2px_rgb(var(--shadow-color)/0.05)] ring-1 ring-line'
                      : 'text-ink-2 hover:bg-surface-2 hover:text-ink',
                  )}
                >
                  <Icon className={cn('size-[18px] shrink-0', isActive ? 'text-accent' : 'text-ink-3 group-hover:text-ink-2')} aria-hidden />
                  <span className="font-medium">{item.label}</span>
                  {isActive ? <span className="ml-auto size-1.5 rounded-full bg-accent" aria-hidden /> : null}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="m-3 rounded-2xl border border-line bg-surface p-3">
        <div className="flex items-center gap-2.5">
          <Avatar name={user.displayName} avatarUrl={user.avatarUrl} color={user.avatarColor} size="sm" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium text-ink">{user.displayName}</p>
            <p className="truncate text-[11.5px] text-ink-3">{user.email}</p>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3">
          <a
            href="/settings"
            onClick={onNavigate}
            className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[12.5px] font-medium text-ink-2 transition-colors hover:text-ink"
          >
            <Settings className="size-3.5" aria-hidden />
            Settings
          </a>
          <div className="flex items-center gap-1.5">
            <ThemeToggle persistProfile className="size-8 border-transparent bg-transparent" />
            <form method="post" action="/auth/signout">
              <button
                type="submit"
                aria-label="Sign out"
                title="Sign out"
                className="inline-flex size-8 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-2 focus-visible:outline-accent"
              >
                <LogOut className="size-4" aria-hidden />
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AppShell({
  active,
  user,
  children,
}: {
  active: ShellSection;
  user: ShellUser;
  children: ReactNode;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      event.preventDefault();
      setPaletteOpen((v) => !v);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  return (
    <div className="min-h-dvh bg-bg">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:text-bg"
      >
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[268px] border-r border-line bg-bg-elevated/70 backdrop-blur-xl lg:block">
        <SidebarContent active={active} user={user} onNewRoom={() => setCreateOpen(true)} onOpenPalette={() => setPaletteOpen(true)} />
      </aside>

      {/* Mobile header */}
      <header className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur-xl lg:hidden">
        <div className="flex h-15 items-center justify-between gap-3 px-4 sm:px-6">
          <Logo href="/dashboard" />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-accent pl-3 pr-3.5 text-[13px] font-medium text-accent-ink transition-all hover:bg-accent-strong active:scale-[0.97]"
            >
              <Plus className="size-4" aria-hidden />
              New room
            </button>
            <ThemeToggle persistProfile className="size-9" />
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label="Open menu"
              aria-expanded={menuOpen}
              className="inline-flex size-9 items-center justify-center rounded-full border border-line bg-surface/70 text-ink transition-colors hover:bg-surface-2"
            >
              <Menu className="size-[18px]" aria-hidden />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile drawer */}
      {menuOpen ? (
        <div className="fixed inset-0 z-[70] lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 animate-fade bg-black/50 backdrop-blur-sm" onClick={() => setMenuOpen(false)} aria-hidden />
          <div className="absolute inset-y-0 left-0 flex w-[86%] max-w-[320px] animate-fade-up flex-col bg-bg-elevated shadow-2xl">
            <button
              type="button"
              onClick={() => setMenuOpen(false)}
              aria-label="Close menu"
              className="absolute right-3 top-5 z-10 inline-flex size-9 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
            >
              <X className="size-5" aria-hidden />
            </button>
            <SidebarContent
              active={active}
              user={user}
              onNavigate={() => setMenuOpen(false)}
              onNewRoom={() => {
                setMenuOpen(false);
                setCreateOpen(true);
              }}
              onOpenPalette={() => {
                setMenuOpen(false);
                setPaletteOpen(true);
              }}
            />
          </div>
        </div>
      ) : null}

      <div className="lg:pl-[268px]">
        <main id="main-content" className="mx-auto w-full max-w-6xl px-4 pb-24 pt-6 sm:px-8 sm:pt-8 lg:px-10 lg:pt-10">
          {!user.emailVerified ? (
            <a
              href="/verify-email"
              className="mb-6 flex items-center gap-3 rounded-2xl border border-warn/25 bg-warn-soft px-4 py-3 text-[13px] leading-snug text-warn transition-colors hover:border-warn/40"
            >
              <MailWarning className="size-4 shrink-0" aria-hidden />
              <span className="flex-1">
                <strong className="font-semibold">Verify your email address.</strong> It keeps your account recoverable and
                unlocks invitations addressed to you.
              </span>
              <ChevronRight className="size-4 shrink-0" aria-hidden />
            </a>
          ) : null}
          {children}
        </main>
      </div>

      <CreateRoomDialog open={createOpen} onClose={() => setCreateOpen(false)} />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onNewRoom={() => setCreateOpen(true)} />
    </div>
  );
}
