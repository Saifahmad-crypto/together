// Browser-side resumable upload engine.
//
// Talks ONLY to TOGETHER's own API for authorization, state and completion and
// PUTs file bytes straight to short-lived presigned storage URLs. The server
// never trusts what this code reports: every part is verified against the
// storage provider and completion re-checks the assembled object.
//
// Lifecycle of one UploadTask:
//   prepare  → POST /api/rooms/:id/files/upload (authorize + reserve quota)
//   transfer → presigned PUT (single) or PUT per part + verified part reports
//   finalize → POST /api/upload-sessions/:id/complete (server verifies object)
//
// Pause aborts the in-flight request but keeps the server session. Resume
// re-reads session state (verified parts + fresh signed URLs) and continues
// with only the missing parts. Single-shot uploads re-send their one request.

import { ApiRequestError, apiFetch, errorMessage } from '@/lib/api-client';
import type {
  FileInfo,
  PresignedPartUrl,
  UploadInitResult,
  UploadPartInfo,
  UploadSessionState,
} from '@/lib/types';

export type UploadPhase =
  | 'queued'
  | 'preparing'
  | 'uploading'
  | 'retrying'
  | 'paused'
  | 'interrupted'
  | 'completing'
  | 'done'
  | 'error'
  | 'canceled';

export interface UploadSnapshot {
  phase: UploadPhase;
  sessionId: string | null;
  fileId: string | null;
  finalName: string | null;
  mode: 'single' | 'multipart' | null;
  loadedBytes: number;
  totalBytes: number;
  uploadedParts: number;
  partCount: number | null;
  message: string | null;
  errorCode: string | null;
}

interface SessionData {
  sessionId: string;
  fileId: string;
  finalName: string;
  mode: 'single' | 'multipart';
  sizeBytes: number;
  uploadUrl: string | null;
  uploadHeaders: Record<string, string>;
  partSizeBytes: number | null;
  partCount: number | null;
  partUrls: Map<number, string>;
  uploadedParts: Map<number, UploadPartInfo>;
  expiresAt: string;
}

class StaleRun extends Error {}

class XhrFailure extends Error {
  readonly status: number;
  readonly aborted: boolean;
  constructor(message: string, status: number, aborted: boolean) {
    super(message);
    this.name = 'XhrFailure';
    this.status = status;
    this.aborted = aborted;
  }
}

class UploadFailure extends Error {
  readonly code: string | null;
  readonly sessionDead: boolean;
  constructor(message: string, code: string | null = null, sessionDead = false) {
    super(message);
    this.name = 'UploadFailure';
    this.code = code;
    this.sessionDead = sessionDead;
  }
}

const XHR_RETRIES = 2; // extra attempts after the first one for transient failures
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function normalizeEtag(raw: string | null | undefined): string {
  return String(raw ?? '').trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
}

function xhrPut(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (loaded: number) => void,
  register: (xhr: XMLHttpRequest | null) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    register(xhr);
    xhr.open('PUT', url, true);
    for (const [name, value] of Object.entries(headers)) {
      try {
        xhr.setRequestHeader(name, value);
      } catch {
        /* header not allowed — signed URL decides */
      }
    }
    xhr.upload.onprogress = (event) => {
      onProgress(event.loaded);
    };
    xhr.onload = () => {
      register(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(normalizeEtag(xhr.getResponseHeader('ETag')));
      } else {
        reject(new XhrFailure(`Storage responded with ${xhr.status}`, xhr.status, false));
      }
    };
    xhr.onerror = () => {
      register(null);
      reject(new XhrFailure('Network connection lost', 0, false));
    };
    xhr.ontimeout = () => {
      register(null);
      reject(new XhrFailure('The upload timed out', 0, false));
    };
    xhr.onabort = () => {
      register(null);
      reject(new XhrFailure('The upload was aborted', 0, true));
    };
    xhr.send(body);
  });
}

export interface UploadTaskOptions {
  roomId: string;
  file: File;
  /** Existing server-side session to continue (user re-selected the file). */
  resumeSessionId?: string | null;
  onUpdate: (snapshot: UploadSnapshot) => void;
}

export class UploadTask {
  readonly file: File;
  private readonly roomId: string;
  private readonly onUpdate: (snapshot: UploadSnapshot) => void;

  private resumeSessionId: string | null;
  private session: SessionData | null = null;
  private snapshot: UploadSnapshot;
  private runId = 0;
  private running = false;
  private paused = false;
  private canceled = false;
  private xhr: XMLHttpRequest | null = null;

  constructor(options: UploadTaskOptions) {
    this.roomId = options.roomId;
    this.file = options.file;
    this.resumeSessionId = options.resumeSessionId ?? null;
    this.onUpdate = options.onUpdate;
    this.snapshot = {
      phase: 'queued',
      sessionId: null,
      fileId: null,
      finalName: null,
      mode: null,
      loadedBytes: 0,
      totalBytes: options.file.size,
      uploadedParts: 0,
      partCount: null,
      message: null,
      errorCode: null,
    };
  }

  getSnapshot(): UploadSnapshot {
    return this.snapshot;
  }

  private emit(patch: Partial<UploadSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.onUpdate(this.snapshot);
  }

  /** Begin (or restart) uploading. Safe to call once; use resume() afterwards. */
  start(): void {
    if (this.running || this.canceled || this.snapshot.phase === 'done') return;
    this.paused = false;
    void this.run();
  }

  /** Continue after pause, network interruption or an error. */
  resume(): void {
    if (this.running || this.canceled || this.snapshot.phase === 'done') return;
    this.paused = false;
    void this.run();
  }

  pause(): void {
    const phase = this.snapshot.phase;
    if (
      phase === 'queued' ||
      phase === 'done' ||
      phase === 'error' ||
      phase === 'canceled' ||
      phase === 'paused' ||
      phase === 'interrupted' ||
      phase === 'completing'
    ) {
      return;
    }
    this.paused = true;
    this.runId += 1;
    this.abortXhr();
    this.emit({
      phase: 'paused',
      loadedBytes: this.confirmedBytes(),
      message: this.session?.mode === 'multipart' && this.snapshot.uploadedParts > 0
        ? 'Paused — finished parts are saved.'
        : 'Paused.',
      errorCode: null,
    });
  }

  /** Permanently cancels the upload and releases its reserved quota. */
  async cancel(): Promise<void> {
    if (this.canceled || this.snapshot.phase === 'done' || this.snapshot.phase === 'canceled') return;
    const sessionId = this.session?.sessionId ?? null;
    this.canceled = true;
    this.runId += 1;
    this.abortXhr();
    this.emit({ phase: 'canceled', message: null, errorCode: null, loadedBytes: 0 });
    if (sessionId) {
      try {
        await apiFetch(`/api/upload-sessions/${sessionId}`, { method: 'DELETE' });
        this.session = null;
      } catch (error) {
        // If the session already completed on the server, cancellation lost the race.
        if (error instanceof ApiRequestError && error.status === 409) {
          this.emit({ phase: 'done', message: null });
          return;
        }
        // Already gone is fine. Anything else stays pending server-side and is
        // removed by the expiry worker; nothing to do in the browser.
        if (!(error instanceof ApiRequestError && (error.status === 404 || error.status === 410))) {
          console.warn('[upload] cancel cleanup deferred:', errorMessage(error));
        }
      }
    }
  }

  private abortXhr(): void {
    const xhr = this.xhr;
    this.xhr = null;
    if (xhr) {
      try {
        xhr.abort();
      } catch {
        /* already finished */
      }
    }
  }

  private stale(runId: number): boolean {
    return this.runId !== runId || this.canceled;
  }

  private checkAlive(runId: number): void {
    if (this.stale(runId)) throw new StaleRun();
  }

  private confirmedBytes(): number {
    if (!this.session) return 0;
    if (this.session.mode === 'single') return 0;
    let total = 0;
    for (const part of this.session.uploadedParts.values()) total += part.sizeBytes;
    return total;
  }

  private applySession(session: SessionData): void {
    this.session = session;
    this.emit({
      sessionId: session.sessionId,
      fileId: session.fileId,
      finalName: session.finalName,
      mode: session.mode,
      totalBytes: session.sizeBytes,
      partCount: session.partCount,
      uploadedParts: session.uploadedParts.size,
      loadedBytes: session.mode === 'single' ? Math.min(this.snapshot.loadedBytes, session.sizeBytes) : this.confirmedBytes(),
    });
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const runId = ++this.runId;
    try {
      if (!this.session) {
        if (this.paused) return;
        this.emit({ phase: 'preparing', message: null, errorCode: null });
        await this.prepare(runId);
      } else {
        this.emit({ phase: 'preparing', message: null, errorCode: null });
        await this.refreshSession(runId);
      }
      this.checkAlive(runId);

      // Two transfer passes at most: if the server reports missing parts on
      // completion (rare race), refresh state and send whatever is missing.
      let completed = false;
      for (let pass = 0; pass < 2 && !completed; pass += 1) {
        this.emit({ phase: 'uploading', message: null, errorCode: null });
        await this.transfer(runId);
        this.checkAlive(runId);
        completed = await this.finalize(runId);
        if (!completed) {
          this.checkAlive(runId);
          await this.refreshSession(runId);
        }
      }
      if (!completed) {
        throw new UploadFailure('Some parts of this file are still missing on the server. Resume to finish it.', 'UPLOAD_INCOMPLETE');
      }
    } catch (error) {
      if (this.stale(runId) || error instanceof StaleRun) {
        // pause()/cancel() already updated the snapshot.
        return;
      }
      if (error instanceof UploadFailure) {
        if (error.sessionDead) {
          this.session = null;
          this.resumeSessionId = null;
        }
        this.emit({
          phase: 'error',
          loadedBytes: this.session?.mode === 'multipart' ? this.confirmedBytes() : 0,
          message: error.message,
          errorCode: error.code,
          uploadedParts: this.session?.uploadedParts.size ?? 0,
        });
        return;
      }
      if (error instanceof ApiRequestError) {
        if (error.code === 'UPLOAD_SESSION_EXPIRED' || error.code === 'UPLOAD_NOT_FOUND' || error.status === 404 || error.status === 410) {
          this.session = null;
          this.resumeSessionId = null;
          this.emit({ phase: 'error', message: error.message, errorCode: error.code, loadedBytes: 0, uploadedParts: 0 });
          return;
        }
        if (error.status === 401) {
          this.emit({ phase: 'error', message: 'Your session expired. Sign in again, then retry.', errorCode: 'UNAUTHENTICATED' });
          return;
        }
        this.emit({ phase: 'error', message: error.message, errorCode: error.code });
        return;
      }
      this.emit({
        phase: 'error',
        message: errorMessage(error, 'Something interrupted this upload. Check your connection and resume.'),
        errorCode: 'NETWORK_ERROR',
      });
    } finally {
      this.running = false;
      this.abortXhr();
    }
  }

  private async prepare(runId: number): Promise<void> {
    // Resuming a server session (page reloaded, user re-selected the file).
    if (this.resumeSessionId) {
      try {
        const state = await apiFetch<UploadSessionState>(`/api/upload-sessions/${this.resumeSessionId}`);
        if (!this.stale(runId)) {
          this.applySession(this.fromSessionState(state));
          this.resumeSessionId = null;
          return;
        }
      } catch (error) {
        if (error instanceof ApiRequestError && [404, 409, 410].includes(error.status)) {
          // Session is gone or expired — fall through and start a new one.
          this.resumeSessionId = null;
        } else {
          throw error;
        }
      }
    }

    let result: UploadInitResult;
    try {
      result = await apiFetch<UploadInitResult>(`/api/rooms/${this.roomId}/files/upload`, {
        method: 'POST',
        body: { fileName: this.file.name, sizeBytes: this.file.size },
      });
    } catch (error) {
      if (error instanceof ApiRequestError) {
        throw new UploadFailure(error.message, error.code);
      }
      throw new UploadFailure('We couldn’t reach the server to start this upload. Check your connection and retry.', 'NETWORK_ERROR');
    }
    const session = this.fromInit(result);
    // Keep the session even if the user paused while authorization was in flight.
    this.applySession(session);
    this.checkAlive(runId);
  }

  private fromInit(result: UploadInitResult): SessionData {
    return {
      sessionId: result.sessionId,
      fileId: result.fileId,
      finalName: result.name,
      mode: result.mode,
      sizeBytes: result.sizeBytes,
      uploadUrl: result.uploadUrl,
      uploadHeaders: result.uploadHeaders ?? {},
      partSizeBytes: result.partSizeBytes,
      partCount: result.partCount,
      partUrls: new Map((result.partUrls ?? []).map((part: PresignedPartUrl) => [part.partNumber, part.url])),
      uploadedParts: new Map(),
      expiresAt: result.expiresAt,
    };
  }

  private fromSessionState(state: UploadSessionState): SessionData {
    return {
      sessionId: state.sessionId,
      fileId: state.fileId,
      finalName: state.name,
      mode: state.mode,
      sizeBytes: state.sizeBytes,
      uploadUrl: state.uploadUrl,
      uploadHeaders: state.uploadHeaders ?? {},
      partSizeBytes: state.partSizeBytes,
      partCount: state.partCount,
      partUrls: new Map((state.partUrls ?? []).map((part: PresignedPartUrl) => [part.partNumber, part.url])),
      uploadedParts: new Map((state.uploadedParts ?? []).map((part: UploadPartInfo) => [part.partNumber, part])),
      expiresAt: state.expiresAt,
    };
  }

  /** Re-reads server state: verified parts + freshly signed URLs. */
  private async refreshSession(runId: number): Promise<void> {
    const current = this.session;
    if (!current) return;
    let state: UploadSessionState;
    try {
      state = await apiFetch<UploadSessionState>(`/api/upload-sessions/${current.sessionId}`);
    } catch (error) {
      if (error instanceof ApiRequestError) {
        const dead = error.status === 404 || error.status === 409 || error.status === 410 || error.code === 'UPLOAD_SESSION_EXPIRED' || error.code === 'UPLOAD_NOT_FOUND';
        throw new UploadFailure(error.message, error.code, dead);
      }
      throw new UploadFailure('We couldn’t reach the server. Check your connection and retry.', 'NETWORK_ERROR');
    }
    if (this.stale(runId)) return;
    // Mutate the existing session object in place so callers holding a
    // reference to it (the transfer loops) see the refreshed parts/URLs.
    Object.assign(current, this.fromSessionState(state));
    this.applySession(current);
  }

  // -------------------------------------------------------------------------
  // Transfer
  // -------------------------------------------------------------------------

  private async transfer(runId: number): Promise<void> {
    const session = this.session;
    if (!session) throw new UploadFailure('This upload session is missing. Retry to start again.', 'UPLOAD_NOT_FOUND', true);
    if (session.mode === 'single') await this.transferSingle(runId, session);
    else await this.transferMultipart(runId, session);
  }

  private async transferSingle(runId: number, session: SessionData): Promise<void> {
    const total = this.file.size;
    let attempt = 0;
    let refreshed = false;
    while (true) {
      this.checkAlive(runId);
      if (!session.uploadUrl) {
        if (refreshed) throw new UploadFailure('Storage didn’t give us an upload link. Please retry.', 'STORAGE_ERROR');
        refreshed = true;
        await this.refreshSession(runId);
        session.uploadUrl = this.session?.uploadUrl ?? null;
        continue;
      }
      this.emit({ phase: 'uploading', loadedBytes: 0, message: null });
      try {
        await xhrPut(
          session.uploadUrl,
          this.file,
          session.uploadHeaders ?? {},
          (loaded) => {
            if (!this.stale(runId)) {
              this.emit({ loadedBytes: Math.min(loaded, total) });
            }
          },
          (xhr) => {
            this.xhr = xhr;
          },
        );
        this.checkAlive(runId);
        this.emit({ loadedBytes: total });
        return;
      } catch (error) {
        if (this.stale(runId)) throw new StaleRun();
        if (!(error instanceof XhrFailure)) throw error;
        if (error.aborted) throw new StaleRun();
        if (error.status >= 400 && error.status < 500 && error.status !== 403 && error.status !== 408 && error.status !== 429) {
          throw new UploadFailure('Storage rejected this upload. Check the file and try again.', 'STORAGE_ERROR');
        }
        if (error.status === 403 && !refreshed) {
          // Presigned link probably expired while paused: re-sign once.
          refreshed = true;
          await this.refreshSession(runId);
          session.uploadUrl = this.session?.uploadUrl ?? null;
          continue;
        }
        attempt += 1;
        if (attempt <= XHR_RETRIES) {
          this.emit({ phase: 'retrying', message: 'Connection hiccup — retrying…' });
          await sleep(400 * attempt);
          continue;
        }
        throw new UploadFailure('The upload was interrupted. Check your connection and resume.', 'INTERRUPTED');
      }
    }
  }

  /** TUS PATCH one chunk; resolves the server-reported Upload-Offset. */
  private xhrPatch(
    url: string,
    body: Blob,
    headers: Record<string, string>,
    onProgress: (loaded: number) => void,
    register: (xhr: XMLHttpRequest | null) => void,
  ): Promise<number | null> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      register(xhr);
      xhr.open('PATCH', url, true);
      for (const [name, value] of Object.entries(headers)) {
        try {
          xhr.setRequestHeader(name, value);
        } catch {
          /* header not allowed — signed URL decides */
        }
      }
      xhr.upload.onprogress = (event) => {
        onProgress(event.loaded);
      };
      xhr.onload = () => {
        register(null);
        if (xhr.status >= 200 && xhr.status < 300) {
          const raw = xhr.getResponseHeader('Upload-Offset');
          const n = raw === null ? NaN : Number(raw);
          resolve(Number.isFinite(n) ? n : null);
        } else {
          reject(new XhrFailure(`Storage responded with ${xhr.status}`, xhr.status, false));
        }
      };
      xhr.onerror = () => {
        register(null);
        reject(new XhrFailure('Network connection lost', 0, false));
      };
      xhr.ontimeout = () => {
        register(null);
        reject(new XhrFailure('The upload timed out', 0, false));
      };
      xhr.onabort = () => {
        register(null);
        reject(new XhrFailure('The upload was aborted', 0, true));
      };
      xhr.send(body);
    });
  }

  /** TUS HEAD: server-side byte offset for this upload session. */
  private async tusHeadOffset(session: SessionData): Promise<number> {
    if (!session.uploadUrl) throw new UploadFailure('Storage didn’t give us an upload link. Please retry.', 'STORAGE_ERROR');
    const res = await fetch(session.uploadUrl, {
      method: 'HEAD',
      headers: { ...(session.uploadHeaders ?? {}), 'tus-resumable': '1.0.0.0' },
    });
    if (!res.ok) throw new UploadFailure('Storage couldn’t report upload progress. Please retry.', 'STORAGE_ERROR');
    const raw = res.headers.get('upload-offset');
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : 0;
  }

  private async transferMultipart(runId: number, session: SessionData): Promise<void> {
    const partCount = session.partCount ?? 0;
    const partSize = session.partSizeBytes ?? 0;
    if (!partCount || !partSize) {
      throw new UploadFailure('This multipart upload is missing its part plan. Cancel it and start again.', 'UPLOAD_VERIFICATION_FAILED', true);
    }
    const total = session.sizeBytes;

    // Sync with the server-reported offset first (resume after interruption
    // or page reload never trusts local progress).
    let offset = await this.tusHeadOffset(session).catch(() => {
      throw new UploadFailure('Connection lost while checking upload progress. Resume when you’re back online.', 'INTERRUPTED');
    });
    this.checkAlive(runId);
    if (offset > total) offset = total;

    while (offset < total) {
      if (this.stale(runId)) throw new StaleRun();
      const partNumber = Math.floor(offset / partSize) + 1;
      const chunkEnd = Math.min(total, partNumber * partSize);
      const blob = this.file.slice(offset, chunkEnd);
      const confirmedBefore = offset;
      let attempt = 0;
      let refreshedForChunk = false;

      while (true) {
        this.checkAlive(runId);
        const live = this.session ?? session;
        if (!live.uploadUrl) {
          throw new UploadFailure('Storage didn’t give us an upload link for this part. Please retry.', 'STORAGE_ERROR');
        }
        const sep = live.uploadUrl.includes('?') ? '&' : '?';
        const url = `${live.uploadUrl}${sep}partNumber=${partNumber}`;
        this.emit({
          phase: attempt === 0 ? 'uploading' : 'retrying',
          loadedBytes: confirmedBefore,
          message: attempt === 0 ? null : `Connection hiccup on part ${partNumber} of ${partCount} — retrying…`,
        });
        try {
          const reported = await this.xhrPatch(
            url,
            blob,
            {
              ...(live.uploadHeaders ?? {}),
              'upload-offset': String(offset),
              'tus-resumable': '1.0.0.0',
            },
            (loaded) => {
              if (!this.stale(runId)) {
                this.emit({ loadedBytes: Math.min(total, confirmedBefore + Math.min(loaded, blob.size)) });
              }
            },
            (xhr) => {
              this.xhr = xhr;
            },
          );
          this.checkAlive(runId);
          const newOffset = reported !== null ? reported : offset + blob.size;
          if (newOffset < offset || newOffset > chunkEnd) {
            // Server disagrees about progress — resync via HEAD and retry.
            offset = await this.tusHeadOffset(live).catch(() => offset);
            break;
          }
          offset = newOffset;
          if (offset >= chunkEnd) {
            // Crossed a part boundary: confirm with the server (offset-based).
            try {
              const report = await apiFetch<{ uploadedParts: UploadPartInfo[] }>(
                `/api/upload-sessions/${live.sessionId}/part-complete`,
                { method: 'POST', body: { partNumber } },
              );
              session.uploadedParts = new Map((report.uploadedParts ?? []).map((part) => [part.partNumber, part]));
            } catch (error) {
              if (error instanceof ApiRequestError) {
                const dead = error.code === 'UPLOAD_SESSION_EXPIRED' || error.code === 'UPLOAD_NOT_FOUND';
                throw new UploadFailure(error.message, error.code, dead);
              }
              throw new UploadFailure('We couldn’t confirm that part with the server. Retrying…', 'NETWORK_ERROR');
            }
            this.emit({ uploadedParts: session.uploadedParts.size, loadedBytes: offset });
          }
          break;
        } catch (error) {
          if (this.stale(runId)) throw new StaleRun();
          if (error instanceof UploadFailure) {
            if (error.sessionDead) throw error;
            // transient confirmation failure → retry below
          } else if (error instanceof XhrFailure) {
            if (error.aborted) throw new StaleRun();
            if (error.status === 401 && !refreshedForChunk) {
              // Signed token expired while paused: refresh once, resync offset.
              refreshedForChunk = true;
              await this.refreshSession(runId);
              const fresh = this.session;
              if (fresh) {
                offset = await this.tusHeadOffset(fresh).catch(() => offset);
                break;
              }
            }
            if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
              throw new UploadFailure(`Storage rejected part ${partNumber} of ${partCount}. Check the file and try again.`, 'STORAGE_ERROR');
            }
          }
          attempt += 1;
          if (attempt > XHR_RETRIES) {
            throw new UploadFailure(
              `Connection lost while uploading part ${partNumber} of ${partCount}. ${session.uploadedParts.size} of ${partCount} parts are saved — resume when you’re back online.`,
              'INTERRUPTED',
            );
          }
          await sleep(400 * attempt);
          // Re-read the server offset before retrying so we never resend
          // bytes the server already has.
          const live2 = this.session ?? session;
          offset = await this.tusHeadOffset(live2).catch(() => offset);
          if (offset >= chunkEnd) break;
        }
      }
    }
    this.emit({ loadedBytes: total, uploadedParts: session.uploadedParts.size });
  }

  // -------------------------------------------------------------------------
  // Completion
  // -------------------------------------------------------------------------

  /** Returns true when the server confirmed and marked the file ready. */
  private async finalize(runId: number): Promise<boolean> {
    const session = this.session;
    if (!session) throw new UploadFailure('This upload session is missing. Retry to start again.', 'UPLOAD_NOT_FOUND', true);
    const total = session.sizeBytes;
    let attempt = 0;
    while (true) {
      this.checkAlive(runId);
      this.emit({ phase: 'completing', loadedBytes: total, message: null });
      try {
        const file = await apiFetch<FileInfo>(`/api/upload-sessions/${session.sessionId}/complete`, { method: 'POST' });
        if (this.stale(runId)) return true; // finished server-side even if UI moved on
        this.emit({ phase: 'done', loadedBytes: total, finalName: file.name, fileId: file.id, message: null, errorCode: null });
        return true;
      } catch (error) {
        if (this.stale(runId)) throw new StaleRun();
        if (error instanceof ApiRequestError) {
          if (error.code === 'UPLOAD_INCOMPLETE') return false;
          if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
            const dead = error.code === 'UPLOAD_SESSION_EXPIRED' || error.code === 'UPLOAD_NOT_FOUND';
            throw new UploadFailure(error.message, error.code, dead);
          }
        }
        attempt += 1;
        if (attempt > 3) {
          throw new UploadFailure('The file was sent but we couldn’t confirm it yet. Resume to finish.', 'UPLOAD_INCOMPLETE');
        }
        this.emit({ phase: 'retrying', message: 'Confirming with the server…' });
        await sleep(500 * attempt);
      }
    }
  }
}

/** Human hint for why an upload failed; used in toasts. */
export function uploadErrorTitle(errorCode: string | null): string {
  switch (errorCode) {
    case 'QUOTA_EXCEEDED':
      return 'Not enough storage';
    case 'FILE_TOO_LARGE':
      return 'File is too large';
    case 'ROOM_NOT_FOUND':
      return 'Room unavailable';
    case 'UPLOAD_SESSION_EXPIRED':
      return 'Upload session expired';
    case 'STORAGE_UNAVAILABLE':
    case 'STORAGE_ERROR':
      return 'Storage unavailable';
    default:
      return 'Upload didn’t finish';
  }
}
