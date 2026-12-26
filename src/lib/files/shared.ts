// Shared file-domain helpers used by both the server API and the browser UI.
// No Node-only imports here: everything in this file must run in the browser.

export type FileCategory = 'image' | 'pdf' | 'audio' | 'video' | 'text' | 'document' | 'archive' | 'other';
export type PreviewKind = 'image' | 'pdf' | 'audio' | 'video' | 'text';

export const FILE_CATEGORIES: readonly FileCategory[] = [
  'image',
  'pdf',
  'audio',
  'video',
  'text',
  'document',
  'archive',
  'other',
];

export const CATEGORY_LABELS: Record<FileCategory, string> = {
  image: 'Images',
  pdf: 'PDFs',
  audio: 'Audio',
  video: 'Video',
  text: 'Text',
  document: 'Documents',
  archive: 'Archives',
  other: 'Other',
};

interface TypeRule {
  category: FileCategory;
  mime: string;
}

// MIME types are derived from the filename extension on the server. A client's
// claimed MIME type is never trusted, and anything not listed here becomes an
// opaque `application/octet-stream` download.
const EXTENSION_RULES: Record<string, TypeRule> = {
  // Images (SVG is deliberately NOT here: it can contain active content)
  png: { category: 'image', mime: 'image/png' },
  jpg: { category: 'image', mime: 'image/jpeg' },
  jpeg: { category: 'image', mime: 'image/jpeg' },
  gif: { category: 'image', mime: 'image/gif' },
  webp: { category: 'image', mime: 'image/webp' },
  avif: { category: 'image', mime: 'image/avif' },
  bmp: { category: 'image', mime: 'image/bmp' },

  // PDF
  pdf: { category: 'pdf', mime: 'application/pdf' },

  // Audio
  mp3: { category: 'audio', mime: 'audio/mpeg' },
  wav: { category: 'audio', mime: 'audio/wav' },
  ogg: { category: 'audio', mime: 'audio/ogg' },
  oga: { category: 'audio', mime: 'audio/ogg' },
  m4a: { category: 'audio', mime: 'audio/mp4' },
  aac: { category: 'audio', mime: 'audio/aac' },
  flac: { category: 'audio', mime: 'audio/flac' },

  // Video
  mp4: { category: 'video', mime: 'video/mp4' },
  webm: { category: 'video', mime: 'video/webm' },
  ogv: { category: 'video', mime: 'video/ogg' },

  // Plain text (always served back as text/plain, never as HTML/JS/CSS)
  txt: { category: 'text', mime: 'text/plain' },
  text: { category: 'text', mime: 'text/plain' },
  md: { category: 'text', mime: 'text/plain' },
  markdown: { category: 'text', mime: 'text/plain' },
  csv: { category: 'text', mime: 'text/plain' },
  tsv: { category: 'text', mime: 'text/plain' },
  json: { category: 'text', mime: 'text/plain' },
  log: { category: 'text', mime: 'text/plain' },
  xml: { category: 'text', mime: 'text/plain' },
  yaml: { category: 'text', mime: 'text/plain' },
  yml: { category: 'text', mime: 'text/plain' },
  ini: { category: 'text', mime: 'text/plain' },
  conf: { category: 'text', mime: 'text/plain' },

  // Documents (download only)
  doc: { category: 'document', mime: 'application/msword' },
  docx: { category: 'document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xls: { category: 'document', mime: 'application/vnd.ms-excel' },
  xlsx: { category: 'document', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  ppt: { category: 'document', mime: 'application/vnd.ms-powerpoint' },
  pptx: { category: 'document', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  odt: { category: 'document', mime: 'application/vnd.oasis.opendocument.text' },
  ods: { category: 'document', mime: 'application/vnd.oasis.opendocument.spreadsheet' },
  odp: { category: 'document', mime: 'application/vnd.oasis.opendocument.presentation' },
  rtf: { category: 'document', mime: 'application/rtf' },

  // Archives
  zip: { category: 'archive', mime: 'application/zip' },
  rar: { category: 'archive', mime: 'application/vnd.rar' },
  '7z': { category: 'archive', mime: 'application/x-7z-compressed' },
  tar: { category: 'archive', mime: 'application/x-tar' },
  gz: { category: 'archive', mime: 'application/gzip' },
  tgz: { category: 'archive', mime: 'application/gzip' },

  // Known active / executable types are still stored, but only as opaque
  // attachments. They are never rendered or previewed.
  html: { category: 'other', mime: 'text/html' },
  htm: { category: 'other', mime: 'text/html' },
  svg: { category: 'other', mime: 'image/svg+xml' },
  js: { category: 'other', mime: 'text/javascript' },
  mjs: { category: 'other', mime: 'text/javascript' },
  css: { category: 'other', mime: 'text/css' },
  exe: { category: 'other', mime: 'application/octet-stream' },
  bat: { category: 'other', mime: 'application/octet-stream' },
  cmd: { category: 'other', mime: 'application/octet-stream' },
  sh: { category: 'other', mime: 'application/x-sh' },
  php: { category: 'other', mime: 'application/octet-stream' },
};

const PREVIEW_MIME: Record<string, PreviewKind> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
  'image/avif': 'image',
  'image/bmp': 'image',
  'application/pdf': 'pdf',
  'audio/mpeg': 'audio',
  'audio/wav': 'audio',
  'audio/ogg': 'audio',
  'audio/mp4': 'audio',
  'audio/aac': 'audio',
  'audio/flac': 'audio',
  'video/mp4': 'video',
  'video/webm': 'video',
  'video/ogg': 'video',
  'text/plain': 'text',
};

export const MAX_FILENAME_LENGTH = 255;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Makes an arbitrary user-supplied filename safe to store, display, put in a
 * Content-Disposition header and use as a ZIP entry:
 *   - strips any directory component (both "/" and "\")
 *   - removes control characters and path-hostile characters
 *   - trims trailing dots/spaces and enforces a 255-character limit
 */
export function sanitizeFileName(input: string): string {
  let name = String(input ?? '').normalize('NFC');
  // Keep only the final path segment.
  name = name.split(/[\\/]/).filter(Boolean).pop() ?? '';
  // Control characters, including NUL/CR/LF, and characters Windows forbids.
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_');
  name = name.replace(/\s+/g, ' ').trim();
  name = name.replace(/^\.+/, '').replace(/[. ]+$/g, '');
  if (!name) name = 'untitled';
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
  if (name.length > MAX_FILENAME_LENGTH) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 17 ? name.slice(dot) : '';
    const base = ext ? name.slice(0, dot) : name;
    name = base.slice(0, MAX_FILENAME_LENGTH - ext.length).replace(/[. ]+$/g, '') + ext;
  }
  return name || 'untitled';
}

export function extensionOf(fileName: string): string {
  const clean = fileName.trim().toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot <= 0 || dot === clean.length - 1) return '';
  return clean.slice(dot + 1);
}

/** Server-authoritative MIME + category lookup from the sanitized extension. */
export function classifyFile(fileName: string): { mimeType: string; category: FileCategory } {
  const rule = EXTENSION_RULES[extensionOf(fileName)];
  if (rule) return { mimeType: rule.mime, category: rule.category };
  return { mimeType: 'application/octet-stream', category: 'other' };
}

export function previewKindFor(mimeType: string): PreviewKind | null {
  return PREVIEW_MIME[mimeType.toLowerCase()] ?? null;
}

export function isSafeInlineMime(mimeType: string): boolean {
  return previewKindFor(mimeType) !== null;
}

/** RFC 6266/5987 Content-Disposition with an ASCII fallback. */
export function contentDisposition(kind: 'attachment' | 'inline', fileName: string): string {
  const fallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** Adds a numeric suffix before the extension: "a.txt" → "a (1).txt". */
export function dedupeName(name: string, used: Set<string>, n: number): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const base = (dot > 0 ? name.slice(0, dot) : name).slice(0, Math.max(1, MAX_FILENAME_LENGTH - ext.length - 12));
  let candidate = `${base} (${n})${ext}`;
  let counter = n;
  while (used.has(candidate.toLowerCase())) {
    counter += 1;
    candidate = `${base} (${counter})${ext}`;
  }
  return candidate;
}

export function formatBytes(bytes: number | null | undefined, opts: { precise?: boolean } = {}): string {
  const value = Number(bytes ?? 0);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const amount = value / 1024 ** exponent;
  const digits = exponent === 0 ? 0 : opts.precise || amount < 10 ? 1 : amount < 100 ? 1 : 0;
  return `${amount.toFixed(digits)} ${units[exponent]}`;
}

export function fileTypeLabel(fileName: string): string {
  const ext = extensionOf(fileName);
  return ext ? ext.toUpperCase() : 'FILE';
}
