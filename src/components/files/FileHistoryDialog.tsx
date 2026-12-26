import { useCallback, useEffect, useState } from 'react';
import { Download, History, RotateCw, Upload } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Badge, Spinner } from '@/components/ui/feedback';
import { apiFetch, errorMessage } from '@/lib/api-client';
import { formatBytes } from '@/lib/files/shared';
import { formatDateTime, relativeTime } from '@/lib/format';
import type { FileHistoryResponse, FileHistoryUpload } from '@/lib/types';

function uploadStatus(file: FileHistoryUpload): { label: string; tone: 'good' | 'neutral' | 'warn' } {
  if (file.status === 'deleted') return { label: 'Deleted', tone: 'neutral' };
  if (file.status === 'deletion_pending') return { label: 'Being deleted', tone: 'warn' };
  if (file.expiresAt && new Date(file.expiresAt).getTime() <= Date.now()) return { label: 'Expired', tone: 'neutral' };
  return { label: 'Available', tone: 'good' };
}

export function FileHistoryDialog({ roomId, open, onClose }: { roomId: string; open: boolean; onClose: () => void }) {
  const [data, setData] = useState<FileHistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'uploads' | 'downloads'>('uploads');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiFetch<FileHistoryResponse>(`/api/rooms/${roomId}/history`));
    } catch (err) {
      setError(errorMessage(err, 'We couldn’t load the history. Please try again.'));
    } finally {
      setLoading(false);
    }
  }, [roomId]);

  useEffect(() => {
    if (!open) return;
    setTab('uploads');
    void load();
  }, [open, load]);

  const uploads = data?.uploads ?? [];
  const downloads = data?.downloads ?? [];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="File history"
      description="Who uploaded and downloaded what in this room — including files that have since been deleted."
      size="lg"
    >
      <div className="flex flex-col gap-4">
        <div role="tablist" aria-label="History type" className="inline-flex w-fit rounded-full border border-line bg-bg/60 p-1">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'uploads'}
            onClick={() => setTab('uploads')}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
              tab === 'uploads' ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink'
            }`}
          >
            <Upload className="size-3.5" aria-hidden />
            Uploads
            <span className="text-[11px] text-ink-3">{uploads.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'downloads'}
            onClick={() => setTab('downloads')}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
              tab === 'downloads' ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink'
            }`}
          >
            <Download className="size-3.5" aria-hidden />
            Downloads
            <span className="text-[11px] text-ink-3">{downloads.length}</span>
          </button>
        </div>

        {loading ? (
          <div className="flex min-h-[180px] items-center justify-center" role="status">
            <Spinner className="size-5 text-accent" />
          </div>
        ) : error ? (
          <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-danger/25 bg-danger-soft/50 px-4 py-6 text-center">
            <p className="text-sm text-ink-2">{error}</p>
            <Button variant="outline" size="sm" icon={<RotateCw className="size-3.5" />} onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : tab === 'uploads' ? (
          uploads.length === 0 ? (
            <p className="rounded-2xl bg-surface-2/60 px-4 py-6 text-center text-sm text-ink-2">
              No uploads yet. Files uploaded to this room will be listed here.
            </p>
          ) : (
            <ul className="flex max-h-[52vh] flex-col divide-y divide-line overflow-y-auto pr-1" data-testid="history-uploads">
              {uploads.map((file) => {
                const status = uploadStatus(file);
                return (
                  <li key={file.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                    <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-ink-2">
                      <Upload className="size-3.5" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="break-all text-[13.5px] font-medium text-ink">{file.name}</p>
                      <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">
                        {file.uploaderName} · {formatBytes(file.sizeBytes)} · {formatDateTime(file.uploadedAt)}
                      </p>
                    </div>
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </li>
                );
              })}
            </ul>
          )
        ) : downloads.length === 0 ? (
          <p className="rounded-2xl bg-surface-2/60 px-4 py-6 text-center text-sm text-ink-2">
            No downloads yet. Every single-file and ZIP download is recorded here.
          </p>
        ) : (
          <ul className="flex max-h-[52vh] flex-col divide-y divide-line overflow-y-auto pr-1" data-testid="history-downloads">
            {downloads.map((entry) => (
              <li key={entry.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-ink-2">
                  <Download className="size-3.5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="break-all text-[13.5px] font-medium text-ink">{entry.fileName}</p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">
                    {entry.userName} · {formatBytes(entry.bytes)} ·{' '}
                    <span title={formatDateTime(entry.downloadedAt)}>{relativeTime(entry.downloadedAt)}</span>
                  </p>
                </div>
                <Badge tone={entry.kind === 'zip' ? 'accent' : 'neutral'} icon={<History className="size-3" aria-hidden />}>
                  {entry.kind === 'zip' ? 'ZIP' : 'File'}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
