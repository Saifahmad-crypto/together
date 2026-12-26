import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  Check,
  CircleAlert,
  Clock3,
  Download,
  Eye,
  FolderOpen,
  History,
  LayoutGrid,
  LayoutList,
  LoaderCircle,
  Package,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Badge, EmptyState, ErrorState, Skeleton, Spinner } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/form';
import { useToast } from '@/components/ui/Toast';
import { cn } from '@/lib/cn';
import { ApiRequestError, apiFetch, errorMessage } from '@/lib/api-client';
import {
  CATEGORY_LABELS,
  FILE_CATEGORIES,
  fileTypeLabel,
  formatBytes,
} from '@/lib/files/shared';
import { UploadTask, uploadErrorTitle, type UploadPhase, type UploadSnapshot } from '@/lib/files/upload-engine';
import { formatDateTime, relativeTime, timeUntil } from '@/lib/format';
import type {
  ActiveUploadInfo,
  FileInfo,
  RoomFilesResponse,
  StorageUsage,
} from '@/lib/types';
import { FileHistoryDialog } from './FileHistoryDialog';
import { FilePreviewDialog } from './FilePreviewDialog';
import { FileTypeIcon } from './FileTypeIcon';

const MAX_CONCURRENT_UPLOADS = 2;
const DONE_VISIBLE_MS = 6000;
const SORT_OPTIONS = [
  { value: 'date:desc', label: 'Newest first' },
  { value: 'date:asc', label: 'Oldest first' },
  { value: 'name:asc', label: 'Name A–Z' },
  { value: 'name:desc', label: 'Name Z–A' },
  { value: 'size:desc', label: 'Largest first' },
  { value: 'size:asc', label: 'Smallest first' },
] as const;

// ---------------------------------------------------------------------------
// Queue types & helpers
// ---------------------------------------------------------------------------

interface QueueItem {
  key: string;
  task: UploadTask | null;
  fileName: string;
  sizeBytes: number;
  status: UploadPhase;
  finalName: string | null;
  loadedBytes: number;
  uploadedParts: number;
  partCount: number | null;
  mode: 'single' | 'multipart' | null;
  message: string | null;
  errorCode: string | null;
  started: boolean;
  sessionId: string | null;
}

const ACTIVE_PHASES: UploadPhase[] = ['preparing', 'uploading', 'retrying', 'completing'];
const isActivePhase = (phase: UploadPhase) => ACTIVE_PHASES.includes(phase);

function queueStatusText(item: QueueItem): string {
  switch (item.status) {
    case 'queued':
      return 'Waiting…';
    case 'preparing':
      return 'Authorizing upload…';
    case 'uploading':
      return item.mode === 'multipart' && item.partCount
        ? `${formatBytes(item.loadedBytes)} of ${formatBytes(item.sizeBytes)} · part ${Math.min(item.uploadedParts + 1, item.partCount)} of ${item.partCount}`
        : `${formatBytes(item.loadedBytes)} of ${formatBytes(item.sizeBytes)}`;
    case 'retrying':
      return item.message ?? 'Retrying…';
    case 'paused':
      return item.message ?? 'Paused.';
    case 'completing':
      return 'Verifying with storage…';
    case 'interrupted':
      return 'Interrupted — finished parts are saved.';
    case 'done':
      return item.mode === 'multipart' && item.partCount
        ? `Uploaded in ${item.partCount} parts`
        : 'Uploaded';
    case 'error':
      return item.message ?? 'Upload failed.';
    case 'canceled':
      return 'Upload canceled';
    default:
      return '';
  }
}

function progressPercent(item: QueueItem): number {
  if (item.status === 'done') return 100;
  if (item.status === 'completing') return 100;
  if (!item.sizeBytes) return 0;
  return Math.max(0, Math.min(100, Math.round((item.loadedBytes / item.sizeBytes) * 100)));
}

function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      /* fall through */
    }
  }
  const plain = /filename\s*=\s*"([^"]+)"/i.exec(header) ?? /filename\s*=\s*([^;]+)/i.exec(header);
  return plain?.[1]?.trim() ?? null;
}

function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// ---------------------------------------------------------------------------
// Presentational pieces
// ---------------------------------------------------------------------------

function StorageMeter({ usage }: { usage: StorageUsage }) {
  const pct = usage.roomQuotaBytes > 0 ? Math.min(100, Math.round((usage.roomBytes / usage.roomQuotaBytes) * 100)) : 0;
  const accountPct =
    usage.accountQuotaBytes > 0 ? Math.min(100, Math.round((usage.accountBytes / usage.accountQuotaBytes) * 100)) : 0;
  const tone = pct >= 95 ? 'bg-danger' : pct >= 80 ? 'bg-warn' : 'bg-accent';
  return (
    <div data-testid="storage-usage" className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-[12px]">
        <span className="font-medium text-ink-2">
          {formatBytes(usage.roomBytes)} of {formatBytes(usage.roomQuotaBytes)} used in this room
        </span>
        <span className="text-ink-3">{pct}%</span>
      </div>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
        role="progressbar"
        aria-label="Room storage used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <div className={`h-full rounded-full transition-[width] duration-500 ${tone}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="text-[11.5px] leading-relaxed text-ink-3">
        Your account: {formatBytes(usage.accountBytes)} of {formatBytes(usage.accountQuotaBytes)} ({accountPct}%) used across
        all rooms.
      </p>
    </div>
  );
}

function UploadQueueRow({
  item,
  onPause,
  onResume,
  onCancel,
  onRemove,
}: {
  item: QueueItem;
  onPause: (item: QueueItem) => void;
  onResume: (item: QueueItem) => void;
  onCancel: (item: QueueItem) => void;
  onRemove: (item: QueueItem) => void;
}) {
  const pct = progressPercent(item);
  const busy = isActivePhase(item.status);
  const tooltip =
    item.finalName && item.finalName !== item.fileName ? `Saved as “${item.finalName}” to avoid a duplicate name` : undefined;
  return (
    <li
      data-testid="upload-item"
      data-file-name={item.fileName}
      data-status={item.status}
      data-mode={item.mode ?? ''}
      className={cn(
        'rounded-2xl border px-3.5 py-3 transition-colors',
        item.status === 'error'
          ? 'border-danger/30 bg-danger-soft/40'
          : item.status === 'done'
            ? 'border-good/30 bg-good-soft/30'
            : 'border-line bg-bg/50',
      )}
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-ink-2">
          {item.status === 'done' ? (
            <Check className="size-4 text-good" aria-hidden />
          ) : item.status === 'error' ? (
            <CircleAlert className="size-4 text-danger" aria-hidden />
          ) : busy ? (
            <LoaderCircle className="size-4 animate-spin text-accent" aria-hidden />
          ) : (
            <Clock3 className="size-4" aria-hidden />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <p className="min-w-0 break-all text-[13.5px] font-medium text-ink">{item.fileName}</p>
            <span className="text-[11.5px] text-ink-3">{formatBytes(item.sizeBytes)}</span>
            {item.mode === 'multipart' ? <Badge tone="neutral">Multipart</Badge> : null}
          </div>
          <p
            className={cn(
              'mt-0.5 text-[12px] leading-relaxed',
              item.status === 'error' ? 'text-danger' : 'text-ink-2',
            )}
            title={tooltip}
          >
            {queueStatusText(item)}
            {item.status === 'done' && item.finalName && item.finalName !== item.fileName ? (
              <> · saved as “{item.finalName}”</>
            ) : null}
          </p>
          {item.status !== 'done' && item.status !== 'canceled' ? (
            <div
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
              role="progressbar"
              aria-label={`Upload progress for ${item.fileName}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              data-testid="upload-progress"
            >
              <div
                className={cn(
                  'h-full rounded-full transition-[width] duration-200',
                  item.status === 'error' ? 'bg-danger' : item.status === 'paused' || item.status === 'interrupted' ? 'bg-ink-3' : 'bg-accent',
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
          ) : null}
        </div>
        <span className="shrink-0 text-[12px] font-medium tabular-nums text-ink-3">{pct}%</span>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
        {item.status === 'uploading' || item.status === 'retrying' || item.status === 'preparing' ? (
          <Button variant="outline" size="sm" icon={<Pause className="size-3.5" />} onClick={() => onPause(item)}>
            Pause
          </Button>
        ) : null}
        {item.status === 'paused' || item.status === 'interrupted' ? (
          <Button variant="primary" size="sm" icon={<Play className="size-3.5" />} onClick={() => onResume(item)}>
            Resume
          </Button>
        ) : null}
        {item.status === 'error' && item.task ? (
          <Button variant="primary" size="sm" icon={<RotateCw className="size-3.5" />} onClick={() => onResume(item)}>
            Retry
          </Button>
        ) : null}
        {busy || item.status === 'paused' || item.status === 'interrupted' || item.status === 'error' ? (
          <Button variant="ghost" size="sm" onClick={() => onCancel(item)}>
            Cancel
          </Button>
        ) : null}
        {item.status === 'done' || item.status === 'canceled' || (item.status === 'error' && !item.task) ? (
          <Button variant="ghost" size="sm" onClick={() => onRemove(item)}>
            Remove
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function FilesSkeleton() {
  return (
    <div className="mt-5 flex flex-col gap-2.5" aria-busy="true" aria-label="Loading files">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-center gap-3 rounded-2xl border border-line bg-bg/40 px-3.5 py-3">
          <Skeleton className="size-10 rounded-xl" />
          <div className="flex-1">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="mt-2 h-3 w-1/3" />
          </div>
          <Skeleton className="h-8 w-20 rounded-full" />
        </div>
      ))}
    </div>
  );
}

type DownloadState =
  | { status: 'idle' }
  | { status: 'working'; label: string; loadedBytes: number; totalBytes: number | null }
  | { status: 'done'; label: string; loadedBytes: number; totalBytes: number | null }
  | { status: 'error'; label: string; message: string };

// ---------------------------------------------------------------------------
// Main section
// ---------------------------------------------------------------------------

export function SharedFilesSection({
  roomId,
  onFilesChanged,
}: {
  roomId: string;
  /** Called after uploads/deletions so the room activity feed can refresh. */
  onFilesChanged?: () => void;
}) {
  const { toast } = useToast();

  const [data, setData] = useState<RoomFilesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [sortValue, setSortValue] = useState<string>('date:desc');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [resumeTarget, setResumeTarget] = useState<ActiveUploadInfo | null>(null);

  const [previewFile, setPreviewFile] = useState<FileInfo | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FileInfo | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [discardingId, setDiscardingId] = useState<string | null>(null);

  const [download, setDownload] = useState<DownloadState>({ status: 'idle' });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const keySeqRef = useRef(0);
  const queueRef = useRef<QueueItem[]>(queue);
  queueRef.current = queue;
  const dataRef = useRef<RoomFilesResponse | null>(data);
  dataRef.current = data;
  const latestLoadRef = useRef<() => Promise<void>>(async () => undefined);
  const onFilesChangedRef = useRef(onFilesChanged);
  onFilesChangedRef.current = onFilesChanged;
  const downloadRetryRef = useRef<(() => void) | null>(null);
  const notifiedRef = useRef(new Set<string>());
  const errorNotifiedRef = useRef(new Set<string>());
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const refreshFiles = useCallback(async () => {
    await latestLoadRef.current();
  }, []);

  const notifyRoomChanged = useCallback(() => {
    onFilesChangedRef.current?.();
  }, []);

  // -------------------------------------------------------------------------
  // Loading
  // -------------------------------------------------------------------------

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadFiles = useCallback(async () => {
    const [sort, order] = sortValue.split(':');
    const params = new URLSearchParams();
    if (debouncedQuery) params.set('q', debouncedQuery);
    if (sort) params.set('sort', sort);
    if (order) params.set('order', order);
    if (typeFilter !== 'all') params.set('type', typeFilter);
    const isInitial = dataRef.current === null;
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    setLoadError(null);
    try {
      const result = await apiFetch<RoomFilesResponse>(`/api/rooms/${roomId}/files?${params.toString()}`);
      setData(result);
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 401) {
        window.location.assign(`/login?next=${encodeURIComponent(`/rooms/${roomId}`)}`);
        return;
      }
      setLoadError(errorMessage(error, 'We couldn’t load the files in this room. Please try again.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [roomId, debouncedQuery, sortValue, typeFilter]);

  latestLoadRef.current = loadFiles;

  useEffect(() => {
    void loadFiles();
  }, [loadFiles, reloadToken]);

  // Drop selection entries for files that disappeared.
  useEffect(() => {
    const files = dataRef.current?.files;
    if (!files) return;
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<string>();
      for (const id of prev) if (files.some((file) => file.id === id)) next.add(id);
      return next.size === prev.size ? prev : next;
    });
  }, [data]);

  // -------------------------------------------------------------------------
  // Queue orchestration
  // -------------------------------------------------------------------------

  const updateTask = useCallback(
    (key: string, snapshot: UploadSnapshot) => {
      setQueue((prev) =>
        prev.map((item) =>
          item.key === key
            ? {
                ...item,
                status: snapshot.phase,
                finalName: snapshot.finalName,
                loadedBytes: snapshot.loadedBytes,
                uploadedParts: snapshot.uploadedParts,
                partCount: snapshot.partCount ?? item.partCount,
                mode: snapshot.mode ?? item.mode,
                message: snapshot.message,
                errorCode: snapshot.errorCode,
                sizeBytes: snapshot.totalBytes || item.sizeBytes,
                sessionId: snapshot.sessionId ?? item.sessionId,
              }
            : item,
        ),
      );

      if (snapshot.phase === 'done') {
        errorNotifiedRef.current.delete(key);
        if (!notifiedRef.current.has(key)) {
          notifiedRef.current.add(key);
          const current = queueRef.current.find((item) => item.key === key);
          const original = current?.fileName ?? 'File';
          const finalName = snapshot.finalName ?? original;
          const renamed = snapshot.finalName && snapshot.finalName !== current?.fileName;
          toastRef.current({
            tone: 'success',
            title: renamed ? 'Uploaded with a new name' : 'Upload complete',
            description: renamed
              ? `“${original}” was saved as “${finalName}” so it wouldn’t clash with an existing file.`
              : `“${finalName}” is now available to everyone in this room.`,
          });
          void refreshFiles();
          notifyRoomChanged();
          window.setTimeout(() => {
            setQueue((prev) => prev.filter((item) => item.key !== key));
          }, DONE_VISIBLE_MS);
        }
      } else if (snapshot.phase === 'error') {
        if (!errorNotifiedRef.current.has(key)) {
          errorNotifiedRef.current.add(key);
          toastRef.current({
            tone: 'error',
            title: uploadErrorTitle(snapshot.errorCode),
            description: snapshot.message ?? 'Something went wrong. Retry when you’re ready.',
          });
          void refreshFiles();
        }
      } else if (snapshot.phase === 'preparing' || snapshot.phase === 'uploading') {
        errorNotifiedRef.current.delete(key);
      }
    },
    [notifyRoomChanged, refreshFiles],
  );

  const createTaskItem = useCallback(
    (file: File, resumeSessionId: string | null, initialError?: { message: string; code: string }): QueueItem => {
      keySeqRef.current += 1;
      const key = `upload-${keySeqRef.current}`;
      if (initialError) {
        return {
          key,
          task: null,
          fileName: file.name,
          sizeBytes: file.size,
          status: 'error',
          finalName: null,
          loadedBytes: 0,
          uploadedParts: 0,
          partCount: null,
          mode: null,
          message: initialError.message,
          errorCode: initialError.code,
          started: true,
          sessionId: null,
        };
      }
      const task = new UploadTask({
        roomId,
        file,
        resumeSessionId,
        onUpdate: (snapshot) => updateTask(key, snapshot),
      });
      return {
        key,
        task,
        fileName: file.name,
        sizeBytes: file.size,
        status: 'queued',
        finalName: null,
        loadedBytes: 0,
        uploadedParts: 0,
        partCount: null,
        mode: null,
        message: null,
        errorCode: null,
        started: false,
        sessionId: resumeSessionId,
      };
    },
    [roomId, updateTask],
  );

  const enqueueFiles = useCallback(
    (incoming: File[]) => {
      if (incoming.length === 0) return;
      const currentData = dataRef.current;
      const maxFileSize = currentData?.config.maxFileSizeBytes ?? Number.MAX_SAFE_INTEGER;
      const activeUploads = currentData?.activeUploads ?? [];
      const usedSessionIds = new Set(
        queueRef.current.map((item) => item.sessionId).filter((id): id is string => Boolean(id)),
      );
      const matchedSessions = new Set<string>();
      let target = resumeTarget;
      if (target) setResumeTarget(null);

      const newItems: QueueItem[] = [];
      for (const file of incoming) {
        let resumeSessionId: string | null = null;
        if (target && target.originalName === file.name && target.sizeBytes === file.size) {
          resumeSessionId = target.sessionId;
          target = null;
          matchedSessions.add(resumeSessionId);
        } else {
          const match = activeUploads.find(
            (upload) =>
              upload.originalName === file.name &&
              upload.sizeBytes === file.size &&
              !usedSessionIds.has(upload.sessionId) &&
              !matchedSessions.has(upload.sessionId),
          );
          if (match) {
            resumeSessionId = match.sessionId;
            matchedSessions.add(match.sessionId);
          }
        }

        if (file.size > maxFileSize) {
          newItems.push(
            createTaskItem(file, null, {
              code: 'FILE_TOO_LARGE',
              message: `Files can be up to ${formatBytes(maxFileSize)}. This one is ${formatBytes(file.size)}.`,
            }),
          );
          continue;
        }
        newItems.push(createTaskItem(file, resumeSessionId));
      }

      setQueue((prev) => [...prev, ...newItems]);
    },
    [createTaskItem, resumeTarget],
  );

  // Start queued items, at most MAX_CONCURRENT_UPLOADS active at once.
  useEffect(() => {
    const active = queue.filter((item) => isActivePhase(item.status)).length;
    const slots = Math.max(0, MAX_CONCURRENT_UPLOADS - active);
    if (slots === 0) return;
    const toStart = queue.filter((item) => item.task && !item.started && item.status === 'queued').slice(0, slots);
    if (toStart.length === 0) return;
    const keys = new Set(toStart.map((item) => item.key));
    setQueue((prev) => prev.map((item) => (keys.has(item.key) ? { ...item, started: true } : item)));
    for (const item of toStart) item.task?.start();
  }, [queue]);

  const handlePause = useCallback((item: QueueItem) => {
    item.task?.pause();
  }, []);

  const handleResume = useCallback((item: QueueItem) => {
    notifiedRef.current.delete(item.key);
    errorNotifiedRef.current.delete(item.key);
    if (item.status === 'error' && (item.errorCode === 'UPLOAD_SESSION_EXPIRED' || item.errorCode === 'UPLOAD_NOT_FOUND')) {
      // The old server session is gone; the task restarts from scratch.
      setQueue((prev) => prev.map((entry) => (entry.key === item.key ? { ...entry, sessionId: null, started: true } : entry)));
    }
    item.task?.resume();
  }, []);

  const handleCancel = useCallback((item: QueueItem) => {
    if (!item.task) {
      setQueue((prev) => prev.filter((entry) => entry.key !== item.key));
      return;
    }
    void item.task.cancel();
    void refreshFiles();
  }, [refreshFiles]);

  const handleRemove = useCallback((item: QueueItem) => {
    setQueue((prev) => prev.filter((entry) => entry.key !== item.key));
  }, []);

  // -------------------------------------------------------------------------
  // Picker & drag-and-drop
  // -------------------------------------------------------------------------

  const openPicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const onFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = '';
      enqueueFiles(files);
    },
    [enqueueFiles],
  );

  const onDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  }, []);

  const onDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }, []);

  const onDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  }, []);

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) enqueueFiles(files);
    },
    [enqueueFiles],
  );

  // -------------------------------------------------------------------------
  // Server-side unfinished uploads
  // -------------------------------------------------------------------------

  const continueActive = useCallback((upload: ActiveUploadInfo) => {
    setResumeTarget(upload);
    fileInputRef.current?.click();
  }, []);

  const discardActive = useCallback(
    async (upload: ActiveUploadInfo) => {
      setDiscardingId(upload.sessionId);
      try {
        await apiFetch(`/api/upload-sessions/${upload.sessionId}`, { method: 'DELETE' });
        toast({ tone: 'success', title: 'Unfinished upload discarded', description: 'Its reserved space was released.' });
      } catch (error) {
        if (!(error instanceof ApiRequestError && [404, 409, 410].includes(error.status))) {
          toast({ tone: 'error', title: 'Couldn’t discard that upload', description: errorMessage(error) });
        }
      } finally {
        setDiscardingId(null);
        await refreshFiles();
      }
    },
    [refreshFiles, toast],
  );

  // -------------------------------------------------------------------------
  // Downloads
  // -------------------------------------------------------------------------

  const runDownload = useCallback(
    async (label: string, request: () => Promise<Response>, fallbackName: string) => {
      setDownload({ status: 'working', label, loadedBytes: 0, totalBytes: null });
      downloadRetryRef.current = () => void runDownload(label, request, fallbackName);
      try {
        const response = await request();
        if (!response.ok) {
          let message = 'Download failed. Please try again.';
          try {
            const payload = (await response.json()) as { error?: { message?: string } };
            if (payload?.error?.message) message = payload.error.message;
          } catch {
            /* not JSON */
          }
          throw new Error(message);
        }
        const name = filenameFromDisposition(response.headers.get('content-disposition')) ?? fallbackName;
        const totalHeader = Number(response.headers.get('content-length'));
        const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null;
        let blob: Blob;
        if (response.body) {
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let loaded = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              loaded += value.byteLength;
              setDownload({ status: 'working', label, loadedBytes: loaded, totalBytes });
            }
          }
          blob = new Blob(chunks as unknown as BlobPart[]);
        } else {
          blob = await response.blob();
        }
        saveBlob(blob, name);
        setDownload({ status: 'done', label, loadedBytes: blob.size, totalBytes: blob.size });
        window.setTimeout(() => {
          setDownload((prev) => (prev.status === 'done' ? { status: 'idle' } : prev));
        }, 3500);
      } catch (error) {
        const message =
          error instanceof Error && !(error instanceof TypeError)
            ? error.message
            : 'We couldn’t reach the server. Check your connection and try again.';
        setDownload({ status: 'error', label, message });
        toast({ tone: 'error', title: 'Download didn’t finish', description: message });
      }
    },
    [toast],
  );

  const downloadSingle = useCallback(
    (file: FileInfo) => {
      void runDownload(
        file.name,
        () => fetch(`/api/files/${file.id}/download`, { credentials: 'same-origin' }),
        file.name,
      );
    },
    [runDownload],
  );

  const downloadZip = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      void runDownload(
        `ZIP of ${ids.length} ${ids.length === 1 ? 'file' : 'files'}`,
        () =>
          fetch(`/api/rooms/${roomId}/files/zip`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json', accept: 'application/zip' },
            body: JSON.stringify({ fileIds: ids }),
          }),
        'shared-files.zip',
      );
    },
    [roomId, runDownload],
  );

  const retryDownload = useCallback(() => {
    downloadRetryRef.current?.();
  }, []);

  // -------------------------------------------------------------------------
  // Delete
  // -------------------------------------------------------------------------

  const handleDelete = useCallback(async () => {
    if (!deleteTarget) return;
    try {
      const result = await apiFetch<{ id: string; status: 'deleted' | 'deletion_pending' }>(
        `/api/files/${deleteTarget.id}`,
        { method: 'DELETE' },
      );
      if (result.status === 'deleted') {
        toast({ tone: 'success', title: 'File deleted', description: `“${deleteTarget.name}” was removed from the room and storage.` });
      } else {
        toast({
          tone: 'info',
          title: 'File removed',
          description: `“${deleteTarget.name}” is hidden from everyone. Storage cleanup will retry automatically.`,
        });
      }
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 401) {
        window.location.assign(`/login?next=${encodeURIComponent(`/rooms/${roomId}`)}`);
        return;
      }
      throw new Error(errorMessage(error, 'We couldn’t delete that file. Please try again.'));
    }
    setDeleteTarget(null);
    setSelected((prev) => {
      if (!prev.has(deleteTarget.id)) return prev;
      const next = new Set(prev);
      next.delete(deleteTarget.id);
      return next;
    });
    setPreviewFile((current) => (current?.id === deleteTarget.id ? null : current));
    await refreshFiles();
    notifyRoomChanged();
  }, [deleteTarget, notifyRoomChanged, refreshFiles, roomId, toast]);

  // -------------------------------------------------------------------------
  // Derived data
  // -------------------------------------------------------------------------

  const files = data?.files ?? [];
  const usage = data?.usage ?? null;
  const config = data?.config ?? null;
  const activeUploads = data?.activeUploads ?? [];
  const activeInQueue = new Set(queue.filter((item) => isActivePhase(item.status) || item.status === 'paused').map((item) => item.sessionId));
  const serverActive = activeUploads.filter((upload) => !activeInQueue.has(upload.sessionId));

  const filtered = debouncedQuery !== '' || typeFilter !== 'all';
  const allSelected = files.length > 0 && files.every((file) => selected.has(file.id));
  const selectedIds = files.filter((file) => selected.has(file.id)).map((file) => file.id);

  const toggleSelected = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAll = useCallback(() => {
    setSelected((prev) => {
      if (files.length > 0 && files.every((file) => prev.has(file.id))) return new Set();
      return new Set(files.map((file) => file.id));
    });
  }, [files]);

  const clearFilters = useCallback(() => {
    setQuery('');
    setDebouncedQuery('');
    setTypeFilter('all');
  }, []);

  const sortOptions = useMemo(() => SORT_OPTIONS, []);

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <section
      aria-labelledby="shared-files-heading"
      data-testid="shared-files"
      className="card-surface animate-rise p-5 [animation-delay:40ms] sm:p-6"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="shared-files-heading" className="flex items-center gap-2 text-[16px] font-semibold tracking-tight text-ink">
            <FolderOpen className="size-4 text-accent" aria-hidden />
            Shared Files
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-2">
            Upload files for everyone in this room. Files stay private and are served through short-lived links.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button variant="outline" size="sm" icon={<History className="size-3.5" />} onClick={() => setHistoryOpen(true)}>
            History
          </Button>
          <button
            type="button"
            onClick={() => void refreshFiles()}
            disabled={refreshing || loading}
            aria-label="Refresh files"
            title="Refresh files"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50"
          >
            <RefreshCw className={refreshing ? 'size-4 animate-spin' : 'size-4'} aria-hidden />
          </button>
        </div>
      </div>

      {/* Upload area */}
      <div
        data-testid="dropzone"
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={cn(
          'mt-5 rounded-2xl border-2 border-dashed px-4 py-5 text-center transition-colors sm:px-5',
          dragging ? 'border-accent bg-accent-soft/60' : 'border-line-strong bg-bg/40',
        )}
      >
        <span
          aria-hidden
          className={cn(
            'mx-auto flex size-11 items-center justify-center rounded-2xl transition-colors',
            dragging ? 'bg-accent text-accent-ink' : 'bg-accent-soft text-accent-strong dark:text-accent',
          )}
        >
          <UploadCloud className="size-5" />
        </span>
        <p className="mt-3 text-[14px] font-medium text-ink">
          {dragging ? 'Drop files to upload' : 'Drag files here, or choose them from your device'}
        </p>
        <p className="mx-auto mt-1 max-w-md text-[12.5px] leading-relaxed text-ink-2">
          {config
            ? `Up to ${formatBytes(config.maxFileSizeBytes)} per file · large files upload in resumable parts · files expire after ${config.defaultExpiryDays} ${config.defaultExpiryDays === 1 ? 'day' : 'days'}.`
            : 'Multiple files welcome. Large files upload in resumable parts.'}
        </p>
        {resumeTarget ? (
          <p className="mx-auto mt-2 inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-[12px] font-medium text-accent-strong dark:text-accent">
            <span className="break-all">Select “{resumeTarget.originalName}” to continue your unfinished upload.</span>
            <button
              type="button"
              aria-label="Cancel resuming"
              className="rounded-full p-0.5 hover:bg-accent/15"
              onClick={() => setResumeTarget(null)}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </p>
        ) : null}
        <div className="mt-3.5 flex justify-center">
          <Button size="sm" icon={<UploadCloud className="size-3.5" />} onClick={openPicker}>
            Choose files
          </Button>
        </div>
        <input
          ref={fileInputRef}
          data-testid="file-input"
          type="file"
          multiple
          aria-label="Upload files"
          className="sr-only"
          tabIndex={-1}
          onChange={onFileInputChange}
        />
      </div>

      {/* Upload queue */}
      {queue.length > 0 ? (
        <ul data-testid="upload-queue" aria-label="Upload queue" className="mt-4 flex flex-col gap-2">
          {queue.map((item) => (
            <UploadQueueRow
              key={item.key}
              item={item}
              onPause={handlePause}
              onResume={handleResume}
              onCancel={handleCancel}
              onRemove={handleRemove}
            />
          ))}
        </ul>
      ) : null}

      {/* Unfinished uploads that can be resumed after a reload */}
      {serverActive.length > 0 ? (
        <div data-testid="active-uploads" className="mt-4 rounded-2xl border border-line bg-bg/50 px-3.5 py-3">
          <p className="flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.1em] text-ink-2">
            <Clock3 className="size-3.5" aria-hidden />
            Unfinished uploads
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {serverActive.map((upload) => (
              <li
                key={upload.sessionId}
                data-testid="active-upload"
                data-file-name={upload.originalName}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface px-3 py-2.5"
              >
                <div className="min-w-0">
                  <p className="break-all text-[13px] font-medium text-ink">{upload.name}</p>
                  <p className="mt-0.5 text-[12px] text-ink-3">
                    {formatBytes(upload.sizeBytes)} ·{' '}
                    {upload.uploadMode === 'multipart' && upload.partCount
                      ? `${upload.uploadedParts} of ${upload.partCount} parts saved`
                      : 'not finished yet'}{' '}
                    · session expires {timeUntil(upload.expiresAt)}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="soft"
                    icon={<Play className="size-3.5" />}
                    onClick={() => continueActive(upload)}
                  >
                    Continue
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={discardingId === upload.sessionId}
                    onClick={() => void discardActive(upload)}
                  >
                    Discard
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11.5px] leading-relaxed text-ink-3">
            To continue, choose the same file again when prompted — finished parts are kept, so only the missing pieces are sent.
          </p>
        </div>
      ) : null}

      {/* Usage */}
      {usage ? (
        <div className="mt-5 border-t border-line pt-4">
          <StorageMeter usage={usage} />
        </div>
      ) : null}

      {/* Download progress / retry */}
      {download.status !== 'idle' ? (
        <div
          data-testid="download-status"
          role={download.status === 'error' ? 'alert' : 'status'}
          className={cn(
            'mt-4 rounded-2xl border px-3.5 py-3',
            download.status === 'error' ? 'border-danger/30 bg-danger-soft/40' : 'border-line bg-bg/50',
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex min-w-0 items-center gap-2 text-[13px] text-ink-2">
              {download.status === 'working' ? (
                <Spinner className="size-4 text-accent" />
              ) : download.status === 'done' ? (
                <Check className="size-4 text-good" aria-hidden />
              ) : (
                <CircleAlert className="size-4 text-danger" aria-hidden />
              )}
              <span className="min-w-0 break-all">
                {download.status === 'error' ? (
                  <>Download failed: {download.message}</>
                ) : download.status === 'done' ? (
                  <>Saved “{download.label}” ({formatBytes(download.loadedBytes)})</>
                ) : (
                  <>
                    Downloading {download.label} · {formatBytes(download.loadedBytes)}
                    {download.totalBytes ? ` of ${formatBytes(download.totalBytes)}` : ''}
                  </>
                )}
              </span>
            </p>
            {download.status === 'error' ? (
              <Button size="sm" variant="outline" icon={<RotateCw className="size-3.5" />} onClick={retryDownload}>
                Retry download
              </Button>
            ) : null}
          </div>
          {download.status === 'working' ? (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2" aria-hidden>
              <div
                className={cn('h-full rounded-full bg-accent transition-[width] duration-200', !download.totalBytes && 'animate-pulse')}
                style={{
                  width: download.totalBytes
                    ? `${Math.min(100, Math.round((download.loadedBytes / download.totalBytes) * 100))}%`
                    : '100%',
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Toolbar */}
      <div className="mt-5 flex flex-col gap-2.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <Input
              type="search"
              aria-label="Search files"
              placeholder="Search files by name…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-10 pl-9 pr-9"
              maxLength={100}
            />
            {query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-3 hover:bg-surface-2 hover:text-ink"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Select
              aria-label="Filter by file type"
              value={typeFilter}
              onChange={(event) => setTypeFilter(event.target.value)}
              className="h-10 min-w-0 flex-1 py-0 text-[13px] sm:w-[148px] sm:flex-none"
            >
              <option value="all">All types</option>
              {FILE_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {CATEGORY_LABELS[category]}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Sort files"
              value={sortValue}
              onChange={(event) => setSortValue(event.target.value)}
              className="h-10 min-w-0 flex-1 py-0 text-[13px] sm:w-[152px] sm:flex-none"
            >
              {sortOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <div className="flex shrink-0 items-center rounded-full border border-line bg-bg/60 p-0.5" role="group" aria-label="File layout">
              <button
                type="button"
                aria-label="List view"
                aria-pressed={view === 'list'}
                title="List view"
                onClick={() => setView('list')}
                className={cn(
                  'inline-flex size-8 items-center justify-center rounded-full transition-colors',
                  view === 'list' ? 'bg-surface text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
                )}
              >
                <LayoutList className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Grid view"
                aria-pressed={view === 'grid'}
                title="Grid view"
                onClick={() => setView('grid')}
                className={cn(
                  'inline-flex size-8 items-center justify-center rounded-full transition-colors',
                  view === 'grid' ? 'bg-surface text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
                )}
              >
                <LayoutGrid className="size-4" aria-hidden />
              </button>
            </div>
          </div>
        </div>

        {/* Select + ZIP bar */}
        {files.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {view === 'list' ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-ink-2">
                <input
                  type="checkbox"
                  aria-label="Select all files"
                  checked={allSelected}
                  onChange={toggleAll}
                  className="size-4 cursor-pointer accent-[var(--accent)]"
                />
                {selectedIds.length > 0 ? `${selectedIds.length} selected` : 'Select all'}
              </label>
            ) : (
              <span className="text-[12.5px] text-ink-2">{selectedIds.length > 0 ? `${selectedIds.length} selected` : 'Select files to build a ZIP'}</span>
            )}
            <Button
              variant="outline"
              size="sm"
              icon={<Package className="size-3.5" />}
              disabled={selectedIds.length === 0 || download.status === 'working'}
              onClick={() => downloadZip(selectedIds)}
            >
              {download.status === 'working' && download.label.startsWith('ZIP') ? 'Preparing ZIP…' : `Download ZIP${selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}`}
            </Button>
          </div>
        ) : null}
      </div>

      {/* File area */}
      {loading && !data ? (
        <FilesSkeleton />
      ) : loadError && !data ? (
        <ErrorState
          className="mt-5"
          title="Files didn’t load"
          message={loadError}
          onRetry={() => {
            if (dataRef.current) void refreshFiles();
            else setReloadToken((token) => token + 1);
          }}
          retrying={refreshing || loading}
        />
      ) : files.length === 0 ? (
        filtered ? (
          <EmptyState
            className="mt-3"
            icon={<Search className="size-5" aria-hidden />}
            title="No files match these filters"
            description="Try a different search term or clear the filters to see everything in this room."
            action={
              <Button variant="outline" size="sm" onClick={clearFilters}>
                Clear filters
              </Button>
            }
          />
        ) : (
          <EmptyState
            className="mt-3"
            icon={<FolderOpen className="size-5" aria-hidden />}
            title="No files shared yet"
            description="Upload documents, photos, videos or anything else — everyone in this room will be able to preview or download them."
            action={
              <Button variant="soft" size="sm" icon={<UploadCloud className="size-3.5" />} onClick={openPicker}>
                Upload your first file
              </Button>
            }
          />
        )
      ) : view === 'list' ? (
        <ul data-testid="file-list" aria-label="Shared files" className="mt-4 flex flex-col gap-2">
          {files.map((file) => (
            <li
              key={file.id}
              data-testid="file-row"
              data-file-name={file.name}
              data-file-id={file.id}
              data-category={file.category}
              className="group flex items-start gap-3 rounded-2xl border border-line bg-bg/40 px-3.5 py-3 transition-colors hover:border-line-strong hover:bg-bg/70"
            >
              <input
                type="checkbox"
                aria-label={`Select ${file.name}`}
                checked={selected.has(file.id)}
                onChange={() => toggleSelected(file.id)}
                className="mt-3 size-4 shrink-0 cursor-pointer accent-[var(--accent)]"
              />
              <FileTypeIcon category={file.category} />
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => setPreviewFile(file)}
                  title="Open preview"
                  className="block max-w-full break-all text-left text-[13.5px] font-medium text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {file.name}
                </button>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-3">
                  <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[10.5px] font-semibold tracking-wide text-ink-2">
                    {fileTypeLabel(file.name)}
                  </span>
                  <span>{formatBytes(file.sizeBytes)}</span>
                  <span aria-hidden>·</span>
                  <span>{file.uploaderName}</span>
                  <span aria-hidden>·</span>
                  <span title={formatDateTime(file.uploadedAt)}>{relativeTime(file.uploadedAt)}</span>
                  <span aria-hidden>·</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock3 className="size-3" aria-hidden />
                    {file.expiresAt ? `Expires ${timeUntil(file.expiresAt)}` : 'No expiry'}
                  </span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => setPreviewFile(file)}
                  aria-label={`Preview ${file.name}`}
                  title="Preview"
                  className="inline-flex size-8 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <Eye className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => downloadSingle(file)}
                  aria-label={`Download ${file.name}`}
                  title="Download"
                  className="inline-flex size-8 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <Download className="size-4" aria-hidden />
                </button>
                {file.canDelete ? (
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(file)}
                    aria-label={`Delete ${file.name}`}
                    title="Delete"
                    className="inline-flex size-8 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <ul data-testid="file-grid" aria-label="Shared files" className="mt-4 grid gap-3 sm:grid-cols-2">
          {files.map((file) => (
            <li
              key={file.id}
              data-testid="file-card"
              data-file-name={file.name}
              data-file-id={file.id}
              data-category={file.category}
              className="flex flex-col rounded-2xl border border-line bg-bg/40 p-3.5 transition-colors hover:border-line-strong hover:bg-bg/70"
            >
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  aria-label={`Select ${file.name}`}
                  checked={selected.has(file.id)}
                  onChange={() => toggleSelected(file.id)}
                  className="mt-3 size-4 shrink-0 cursor-pointer accent-[var(--accent)]"
                />
                <FileTypeIcon category={file.category} className="size-11 rounded-2xl" iconClassName="size-5" />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => setPreviewFile(file)}
                    title="Open preview"
                    className="block w-full break-all text-left text-[13.5px] font-medium leading-snug text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {file.name}
                  </button>
                  <p className="mt-1 text-[12px] text-ink-3">
                    {fileTypeLabel(file.name)} · {formatBytes(file.sizeBytes)}
                  </p>
                </div>
              </div>
              <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-3">
                <span>{file.uploaderName}</span>
                <span aria-hidden>·</span>
                <span title={formatDateTime(file.uploadedAt)}>{relativeTime(file.uploadedAt)}</span>
                <span aria-hidden>·</span>
                <span>{file.expiresAt ? `Expires ${timeUntil(file.expiresAt)}` : 'No expiry'}</span>
              </p>
              <div className="mt-3 flex items-center justify-end gap-1 border-t border-line pt-2.5">
                <Button variant="ghost" size="sm" icon={<Eye className="size-3.5" />} onClick={() => setPreviewFile(file)}>
                  Preview
                </Button>
                <Button variant="soft" size="sm" icon={<Download className="size-3.5" />} onClick={() => downloadSingle(file)}>
                  Download
                </Button>
                {file.canDelete ? (
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(file)}
                    aria-label={`Delete ${file.name}`}
                    title="Delete"
                    className="inline-flex size-8 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}

      {loadError && data ? (
        <p role="alert" className="mt-3 rounded-xl border border-danger/25 bg-danger-soft/40 px-3.5 py-2.5 text-[12.5px] text-ink-2">
          {loadError}
        </p>
      ) : null}

      {/* Dialogs */}
      <FilePreviewDialog
        file={previewFile}
        onClose={() => setPreviewFile(null)}
        onDownload={(file) => downloadSingle(file)}
        onDelete={(file) => {
          setPreviewFile(null);
          setDeleteTarget(file);
        }}
      />
      <FileHistoryDialog roomId={roomId} open={historyOpen} onClose={() => setHistoryOpen(false)} />
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete this file?"
        description={deleteTarget ? `“${deleteTarget.name}” will be permanently removed for everyone in this room.` : undefined}
        confirmLabel="Delete file"
        confirmLabelBusy="Deleting…"
        icon={<Trash2 className="size-4" aria-hidden />}
      >
        <p>
          It will disappear from Shared Files right away and the stored copy is erased from private storage. Its upload and
          download history stays in the room log.
        </p>
      </ConfirmDialog>
    </section>
  );
}
