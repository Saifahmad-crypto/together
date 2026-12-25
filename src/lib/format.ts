import type { AvatarColor } from './types';

export const AVATAR_PALETTE: Record<AvatarColor, { bg: string; fg: string; label: string }> = {
  ember: { bg: '#d9552a', fg: '#fff8f3', label: 'Ember' },
  amber: { bg: '#b47a1d', fg: '#fffaf0', label: 'Amber' },
  moss: { bg: '#4c7a45', fg: '#f6fbf2', label: 'Moss' },
  teal: { bg: '#1d7573', fg: '#f0fbfa', label: 'Teal' },
  sky: { bg: '#2c6ca3', fg: '#f2f8ff', label: 'Sky' },
  indigo: { bg: '#4853b5', fg: '#f4f5ff', label: 'Indigo' },
  plum: { bg: '#84479a', fg: '#fbf4ff', label: 'Plum' },
  rose: { bg: '#b34567', fg: '#fff4f7', label: 'Rose' },
};

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return `${first}${last}`.toUpperCase();
}

const DATE_FMT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, DATE_FMT).format(date);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, { ...DATE_FMT, hour: 'numeric', minute: '2-digit' }).format(date);
}

/** "just now", "4 min ago", "3 hr ago", "Yesterday", "5 days ago", then a date. */
export function relativeTime(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return formatDate(iso);
}

/** "in 6 days" / "in 3 hours" / "expired" — used for invitation expiry hints. */
export function timeUntil(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return 'never expires';
  const diff = new Date(iso).getTime() - now;
  if (Number.isNaN(diff)) return '';
  if (diff <= 0) return 'expired';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `in ${Math.max(1, minutes)} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `in ${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.round(hours / 24);
  if (days <= 45) return `in ${days} days`;
  return `on ${formatDate(iso)}`;
}

export function formatCodeForDisplay(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}
