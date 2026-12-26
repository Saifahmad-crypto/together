import { useCallback, useEffect, useState } from 'react';
import { Download, FileQuestion, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/feedback';
import { apiFetch, errorMessage } from '@/lib/api-client';
import { CATEGORY_LABELS, formatBytes } from '@/lib/files/shared';
import { formatDateTime } from '@/lib/format';
import type { FileInfo, FilePreviewPayload } from '@/lib/types';

const TEXT_PREVIEW_LIMIT = 200 * 1024;

/**
 * Safe in-browser preview. Only raster images, PDFs, audio, video and small
 * plain-text files are ever rendered — always from a short-lived signed URL and
 * never via innerHTML. Everything else shows metadata plus a download button.
 */
export function FilePreviewDialog({
  file,
  onClose,
  onDownload,
  onDelete,
}: {
  file: FileInfo | null;
  onClose: () => void;
  onDownload: (file: FileInfo) => void;
  onDelete?: (file: FileInfo) => void;
}) {
  const open = Boolean(file);
  const [payload, setPayload] = useState<FilePreviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState<{ content: string | null; loading: boolean; error: string | null }>({
    content: null,
    loading: false,
    error: null,
  });

  const load = useCallback(async (fileId: string) => {
    setLoading(true);
    setError(null);
    setPayload(null);
    try {
      const result = await apiFetch<FilePreviewPayload>(`/api/files/${fileId}/preview`);
      setPayload(result);
    } catch (err) {
      setError(errorMessage(err, 'We couldn’t open this preview. Please try again.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!file) {
      setPayload(null);
      setError(null);
      setText({ content: null, loading: false, error: null });
      return;
    }
    setText({ content: null, loading: false, error: null });
    void load(file.id);
  }, [file, load]);

  // Plain-text previews are fetched from the signed URL as text only and
  // rendered inside <pre>, so their content can never become markup.
  const preview = payload?.preview ?? null;
  useEffect(() => {
    if (!preview || preview.kind !== 'text') return;
    const sizeBytes = payload?.file.sizeBytes ?? 0;
    if (sizeBytes > TEXT_PREVIEW_LIMIT) return;
    const controller = new AbortController();
    setText({ content: null, loading: true, error: null });
    fetch(preview.url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Preview request failed (${response.status})`);
        return response.text();
      })
      .then((content) => setText({ content, loading: false, error: null }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setText({ content: null, loading: false, error: errorMessage(err, 'We couldn’t load the text preview.') });
      });
    return () => controller.abort();
  }, [preview, payload?.file.sizeBytes]);

  const info = payload?.file ?? file;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={info?.name ?? 'File preview'}
      description={
        info
          ? `${CATEGORY_LABELS[info.category]} · ${formatBytes(info.sizeBytes)} · uploaded by ${info.uploaderName}`
          : undefined
      }
      size="xl"
    >
      {loading ? (
        <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 text-ink-3" role="status">
          <Spinner className="size-5 text-accent" />
          <span className="text-sm">Preparing a secure preview link…</span>
        </div>
      ) : error ? (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-danger/25 bg-danger-soft/50 px-5 py-8 text-center">
          <p className="text-sm text-ink-2">{error}</p>
          <Button variant="outline" size="sm" icon={<RotateCw className="size-3.5" />} onClick={() => info && void load(info.id)}>
            Try again
          </Button>
        </div>
      ) : preview && info ? (
        <div className="flex flex-col gap-4">
          {preview.kind === 'image' ? (
            <div className="flex max-h-[58vh] items-center justify-center overflow-hidden rounded-2xl border border-line bg-bg p-2">
              <img src={preview.url} alt={`Preview of ${info.name}`} className="max-h-[56vh] w-auto max-w-full object-contain" />
            </div>
          ) : null}

          {preview.kind === 'pdf' ? (
            <iframe
              src={preview.url}
              title={`PDF preview of ${info.name}`}
              className="h-[58vh] w-full rounded-2xl border border-line bg-bg"
            />
          ) : null}

          {preview.kind === 'audio' ? (
            <div className="rounded-2xl border border-line bg-bg px-4 py-6">
              <audio controls src={preview.url} className="w-full" aria-label={`Audio preview of ${info.name}`} />
            </div>
          ) : null}

          {preview.kind === 'video' ? (
            <div className="overflow-hidden rounded-2xl border border-line bg-black">
              <video controls src={preview.url} className="max-h-[58vh] w-full" aria-label={`Video preview of ${info.name}`} />
            </div>
          ) : null}

          {preview.kind === 'text' ? (
            info.sizeBytes > TEXT_PREVIEW_LIMIT ? (
              <p className="rounded-2xl border border-dashed border-line-strong bg-bg/60 px-4 py-6 text-center text-sm leading-relaxed text-ink-2">
                This text file is {formatBytes(info.sizeBytes)} — too large to preview inline. Download it to read it.
              </p>
            ) : text.loading ? (
              <div className="flex min-h-[160px] items-center justify-center" role="status">
                <Spinner className="size-5 text-accent" />
              </div>
            ) : text.error ? (
              <p role="alert" className="rounded-2xl border border-danger/25 bg-danger-soft/50 px-4 py-4 text-sm text-ink-2">
                {text.error}
              </p>
            ) : (
              <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-line bg-bg p-4 font-mono text-[12.5px] leading-relaxed text-ink">
                {text.content ?? ''}
              </pre>
            )
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <p className="text-[12px] leading-relaxed text-ink-3">
              Preview link expires {formatDateTime(preview.expiresAt)}. Downloads are always served as attachments.
            </p>
            <div className="flex items-center gap-2">
              {onDelete && info.canDelete ? (
                <Button variant="ghost" size="sm" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => onDelete(info)}>
                  Delete
                </Button>
              ) : null}
              <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => info && onDownload(info)}>
                Download
              </Button>
            </div>
          </div>
        </div>
      ) : info ? (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col items-center rounded-2xl border border-dashed border-line-strong bg-bg/50 px-5 py-8 text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-surface-2 text-ink-2">
              <FileQuestion className="size-5" aria-hidden />
            </span>
            <p className="mt-3 text-sm font-medium text-ink">No inline preview for this file type</p>
            <p className="mt-1 max-w-sm text-[13px] leading-relaxed text-ink-2">
              For everyone’s safety, only images, PDFs, audio, video and plain text can be previewed in the browser. Download
              this file to open it with an app you trust.
            </p>
          </div>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-2xl bg-surface-2/60 px-4 py-3.5 text-[13px] sm:grid-cols-2">
            <div className="flex justify-between gap-3 sm:block">
              <dt className="text-ink-3">File name</dt>
              <dd className="break-all font-medium text-ink sm:mt-0.5">{info.name}</dd>
            </div>
            <div className="flex justify-between gap-3 sm:block">
              <dt className="text-ink-3">Type</dt>
              <dd className="font-medium text-ink sm:mt-0.5">{CATEGORY_LABELS[info.category]} · {info.mimeType}</dd>
            </div>
            <div className="flex justify-between gap-3 sm:block">
              <dt className="text-ink-3">Size</dt>
              <dd className="font-medium text-ink sm:mt-0.5">{formatBytes(info.sizeBytes, { precise: true })}</dd>
            </div>
            <div className="flex justify-between gap-3 sm:block">
              <dt className="text-ink-3">Uploaded</dt>
              <dd className="font-medium text-ink sm:mt-0.5">{formatDateTime(info.uploadedAt)} by {info.uploaderName}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            {onDelete && info.canDelete ? (
              <Button variant="ghost" size="sm" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={() => onDelete(info)}>
                Delete
              </Button>
            ) : null}
            <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => onDownload(info)}>
              Download file
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
