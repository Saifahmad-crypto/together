import { useCallback, useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api-client';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';

interface StorageStats {
  quotaBytes: number;
  usedBytes: number;
  availableBytes: number | null;
  usedMb: string;
  availableMb: string | null;
  fileCount: number;
  typeDistribution: Record<string, number>;
  largestFiles: Array<{ name: string; sizeMb: number | string }>;
}

interface StorageDashboardProps {
  roomId: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function StorageDashboard({ roomId }: StorageDashboardProps) {
  const { toast } = useToast();
  const [stats, setStats] = useState<StorageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<StorageStats>(`/api/rooms/${roomId}/storage`);
      setStats(data);
    } catch (err) {
      const message = errorMessage(err, 'Failed to load storage stats');
      setError(message);
      toast({ tone: 'error', title: 'Failed to load storage', description: 'Please try again.' });
    } finally {
      setLoading(false);
    }
  }, [roomId, toast]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  if (loading) {
    return (
      <div className="py-8 text-center">
        <Loader2 className="size-4 mx-auto mb-2 animate-spin" aria-hidden />
        <p className="text-[12px] text-ink-2">Loading storage stats…</p>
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

  if (!stats) {
    return <p className="text-[12px] text-ink-2">No storage data available</p>;
  }

  const { quotaBytes, usedBytes, availableBytes, usedMb, availableMb, fileCount, typeDistribution, largestFiles } = stats;

  return (
    <div className="rounded-2xl bg-surface-2/50 p-6">
      <h2 className="mb-4 text-xl font-bold text-ink">Storage overview</h2>

      <div className="mb-6 grid grid-cols-2 gap-4">
        <div>
          <p className="text-[12px] uppercase tracking-wider text-ink-2">Quota</p>
          <p className={cn('text-2xl font-bold', quotaBytes > 0 ? 'text-accent-strong' : 'text-ink-2')}>
            {quotaBytes > 0 ? formatBytes(quotaBytes) : 'Server default'}
          </p>
        </div>
        <div>
          <p className="text-[12px] uppercase tracking-wider text-ink-2">Used</p>
          <p className="text-2xl font-bold text-accent-strong">
            {formatBytes(usedBytes)} ({usedMb} MB)
          </p>
        </div>
      </div>

      {quotaBytes > 0 && availableBytes !== null ? (
        <div className="mb-4">
          <p className="text-[12px] uppercase tracking-wider text-ink-2">Available</p>
          <p className={cn('text-lg font-medium', availableBytes >= 0 ? 'text-good' : 'text-warn')}>
            {availableBytes >= 0 ? `${formatBytes(availableBytes)} (${availableMb} MB)` : 'Over quota'}
          </p>
        </div>
      ) : null}

      <div className="mb-6 grid grid-cols-2 gap-3">
        <div>
          <p className="text-[12px] uppercase tracking-wider text-ink-2">Files</p>
          <p className="text-2xl font-bold text-ink">{fileCount}</p>
        </div>
        <div>
          <p className="text-[12px] uppercase tracking-wider text-ink-2">Types</p>
          <p className="text-2xl font-bold text-ink">{Object.keys(typeDistribution).length}</p>
        </div>
      </div>

      {largestFiles.length > 0 ? (
        <div className="mt-4">
          <p className="text-[12px] uppercase tracking-wider text-ink-2">Largest files</p>
          <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] text-ink-2">
            {largestFiles.map((f) => (
              <div key={f.name} className="flex items-center justify-between gap-2">
                <span className="w-32 truncate">{f.name}</span>
                <span>{f.sizeMb} MB</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
