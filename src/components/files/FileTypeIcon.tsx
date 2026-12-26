import {
  File as FileIcon,
  FileArchive,
  FileText,
  FileType2,
  Film,
  Image as ImageIcon,
  Music,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import type { FileCategory } from '@/lib/files/shared';

const ICONS: Record<FileCategory, { icon: LucideIcon; className: string }> = {
  image: { icon: ImageIcon, className: 'bg-accent-soft text-accent-strong dark:text-accent' },
  pdf: { icon: FileText, className: 'bg-danger-soft text-danger' },
  audio: { icon: Music, className: 'bg-warn-soft text-warn' },
  video: { icon: Film, className: 'bg-accent-soft text-accent-strong dark:text-accent' },
  text: { icon: FileType2, className: 'bg-surface-2 text-ink-2' },
  document: { icon: FileText, className: 'bg-good-soft text-good' },
  archive: { icon: FileArchive, className: 'bg-warn-soft text-warn' },
  other: { icon: FileIcon, className: 'bg-surface-2 text-ink-2' },
};

export function FileTypeIcon({
  category,
  className,
  iconClassName,
}: {
  category: FileCategory;
  className?: string;
  iconClassName?: string;
}) {
  const meta = ICONS[category] ?? ICONS.other;
  const Icon = meta.icon;
  return (
    <span
      aria-hidden
      className={cn('inline-flex size-10 shrink-0 items-center justify-center rounded-xl', meta.className, className)}
    >
      <Icon className={cn('size-[18px]', iconClassName)} />
    </span>
  );
}
