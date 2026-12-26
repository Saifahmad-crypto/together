import { apiFetch } from '@/lib/api-client';
import { Loader2, TrendingUp, LayoutGrid, List, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Toast, useToast } from '@/components/ui/Toast';

interface StorageStats {
  quotaBytes: number;
  usedBytes: number;
  availableBytes: number | null;
  usedMb: string;
  availableMb: string | null;
  fileCount: number;
  typeDistribution: Record<string, number>;
  largestFiles: { name: string; sizeMb: string }[];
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

  useEffect(() => {
    loadStats();
  }, []);

  const loadStats = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${roomId}/storage`, {
        credentials: 'same-origin',
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error ?? 'Failed to load storage stats');
      }

      const data = await res.json();
      setStats(data);
    } catch (err: any) {
      console.error('[storage] failed to load:', err);
      setError(err?.message ?? 'Failed to load storage stats');
      toast({
        tone: 'error',
        title: 'Failed to load storage',
        description: 'Please try again.',
      });
    } finally {
      setLoading(false);
    }
  };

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
    <div className="p-6 bg-surface-2/50 rounded-2xl">
      <h2 className="text-xl font-bold text-ink mb-4">Storage Overview</h2>

      <div className="grid grid-cols-2 gap-4 mb-6">
        <div>
          <p className="text-[12px] text-ink-2 uppercase tracking-wider">Quota</p>
          <p className="text-2xl font-bold {quotaBytes > 0 ? 'text-primary' : 'text-ink-2'}">
            {quotaBytes > 0 ? formatBytes(quotaBytes) : 'Unlimited'}
          </p>
        </div>
        <div>
          <p className="text-[12px] text-ink-2 uppercase tracking-wider">Used</p>
          <p className="text-2xl font-bold text-primary">
            {usedMb} / {quotaBytes > 0 ? formatBytes(quotaBytes) : 'Unlimited'}
          </p>
        </div>
      </div>

      {quotaBytes > 0 && availableBytes !== null && (
        <div className="mb-4">
          <p className="text-[12px] text-ink-2 uppercase tracking-wider">Available</p>
          <p className="text-lg font-medium {availableMb >= 0 ? 'text-good' : 'text-warn'}">
            {availableMb >= 0 ? formatBytes(availableBytes) : 'Over quota'}
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 mb-6">
        <div>
          <p className="text-[12px] text-ink-2 uppercase tracking-wider">Files</p>
          <p className="text-2xl font-bold">{fileCount}</p>
        </div>
        <div>
          <p className="text-[12px] text-ink-2 uppercase tracking-wider">Types</p>
          <p className="text-2xl font-bold">{Object.keys(typeDistribution).length}</p>
        </div>
      </div>

      <div className="mt-4">
        <p className="text-[12px] text-ink-2 uppercase tracking-wider">Largest files</p>
        <div className="grid grid-cols-2 gap-2 text-[10px]">
          {largestFiles.map((f, i) => (
            <div key={i} className="flex items-center justify-between">
              <span className="truncate w-32">{f.name}</span>
              <span>{f.sizeMb} MB</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}