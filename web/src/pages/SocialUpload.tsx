import { type ReactNode, useRef, useState } from 'react';
import type { SocialMedia } from '../../../src/shared/social.ts';
import { message, upload } from '../api.ts';
import { t } from '../i18n.ts';

export function useUploader(onAdded: (media: SocialMedia) => void) {
  const [progress, setProgress] = useState<{ name: string; fraction: number } | null>(null);
  const [error, setError] = useState('');
  /** One at a time, so a phone is not asked to send several videos at once. */
  const add = async (files: File[]) => {
    setError('');
    for (const file of files) {
      setProgress({ name: file.name, fraction: 0 });
      try {
        onAdded(await upload<SocialMedia>(`/api/social/media?name=${encodeURIComponent(file.name)}`, file, (fraction) => setProgress({ name: file.name, fraction })));
      } catch (e) {
        setError(message(e));
        break;
      }
    }
    setProgress(null);
  };
  return { add, progress, error };
}

export function UploadButton({ uploader, children }: { uploader: ReturnType<typeof useUploader>; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const { progress } = uploader;
  return (
    <span className="uploader">
      <button type="button" disabled={Boolean(progress)} onClick={() => input.current!.click()}>{children}</button>
      <input
        ref={input} type="file" hidden multiple aria-label={t('Add pictures or video')}
        accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,.m4v"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) void uploader.add(files);
        }}
      />
      {progress && (
        <span className="progress" role="status">
          <progress value={progress.fraction} max={1} />
          <span className="muted">{progress.fraction < 1 ? t('Adding {name}: {percent}%', { name: progress.name, percent: Math.floor(progress.fraction * 100) }) : t('Checking {name}…', { name: progress.name })}</span>
        </span>
      )}
    </span>
  );
}
