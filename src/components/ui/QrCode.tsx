import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { cn } from '@/lib/cn';

/**
 * Renders a QR code for an invitation URL. Always dark modules on a warm white
 * tile — inverted QR codes confuse some phone cameras, so the tile stays light
 * in both themes.
 */
export function QrCode({
  value,
  size = 220,
  downloadName,
  className,
}: {
  value: string;
  size?: number;
  downloadName?: string;
  className?: string;
}) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDataUrl(null);
    setFailed(false);
    import('qrcode')
      .then((mod) =>
        mod.default.toDataURL(value, {
          errorCorrectionLevel: 'M',
          margin: 2,
          width: 640,
          color: { dark: '#1b1916', light: '#fffdf9' },
        }),
      )
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [value]);

  return (
    <div className={cn('flex flex-col items-center gap-2.5', className)}>
      <div
        className="relative overflow-hidden rounded-2xl border border-line bg-[#fffdf9] p-2 shadow-[0_18px_40px_-26px_rgba(0,0,0,0.45)]"
        style={{ width: size + 16, height: size + 16 }}
      >
        {dataUrl ? (
          <img src={dataUrl} alt="QR code for this invitation link" width={size} height={size} className="size-full" />
        ) : failed ? (
          <div className="flex size-full items-center justify-center px-4 text-center text-xs text-[#6b655b]">
            QR code unavailable — copy the link instead.
          </div>
        ) : (
          <div className="skeleton size-full rounded-xl opacity-60" aria-hidden />
        )}
      </div>
      {downloadName && dataUrl ? (
        <a
          href={dataUrl}
          download={`${downloadName}.png`}
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2 transition-colors hover:text-ink"
        >
          <Download className="size-3.5" aria-hidden />
          Download QR
        </a>
      ) : null}
    </div>
  );
}
