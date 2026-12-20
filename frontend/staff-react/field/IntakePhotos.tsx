import { failureFrom } from '../../../shared/api-types.ts';
import { useContext, useEffect, useRef, useState } from 'react';
import { Check, Image, LoaderCircle, X } from 'lucide-react';
import { apiBlob } from '../../../shared/api.ts';
import { attachmentUrl } from '../../../shared/attachments.ts';
import { ActivityContext, Modal } from './ui';
import type { PhotoProgress, PhotoSide } from './intake-upload';
import { intakePhotoError } from './photos';

function PhotoStatus({
  label,
  progress,
  saved
}: {
  label: string;
  progress?: PhotoProgress;
  saved: boolean;
}) {
  if (!progress && !saved) return null;
  const state = saved ? 'saved' : progress?.error ? 'failed' : 'uploading';
  const Icon = state === 'saved' ? Check : state === 'failed' ? X : LoaderCircle;
  const status = saved ? `${label}已上传` : progress?.error || `${label}${progress?.label}`;
  return (
    <>
      {state === 'uploading' && (
        <span
          className="field-photo-progress"
          role="progressbar"
          aria-valuenow={progress?.value}
          aria-label={`${label}上传进度`}
          style={{ clipPath: `inset(0 ${100 - (progress?.value ?? 0)}% 0 0)` }}
        />
      )}
      <span className={`field-photo-status is-${state}`} title={status} role="status">
        <Icon size={17} strokeWidth={3} aria-hidden="true" />
        <span className="field-sr-only">{status}</span>
      </span>
    </>
  );
}

export function useStoredPhoto(id: string, photoId?: string) {
  const active = useContext(ActivityContext);
  const [remote, setRemote] = useState(''),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    setRemote('');
    setError('');
    if (!active || !photoId) return;
    const controller = new AbortController();
    let url = '';
    apiBlob(attachmentUrl(id, photoId), { signal: controller.signal })
      .then((blob: Blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setRemote(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('照片加载失败');
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [active, id, photoId, retry]);
  return { remote, error, retryLoad: () => setRetry((value) => value + 1) };
}

export function PhotoUpload<T extends PhotoSide | 'supplement'>({
  id,
  side,
  photoId,
  preview,
  busy,
  progress,
  missing,
  accept,
  validateFile,
  onChecking,
  onFile,
  label: customLabel
}: {
  id: string;
  side: T;
  photoId?: string;
  preview?: string;
  busy: boolean;
  progress?: PhotoProgress;
  missing?: boolean;
  accept: string;
  validateFile: (file: File) => string | Promise<string>;
  onChecking?: (side: string, checking: boolean) => void;
  onFile: (side: T, file: File) => void;
  label?: string;
}) {
  const active = useContext(ActivityContext);
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const [filename, setFilename] = useState('');
  const selection = useRef(0);
  const [checking, setChecking] = useState(false);
  const savedOriginal = !!photoId && !preview;
  const disabled = busy || savedOriginal;
  useEffect(() => {
    onChecking?.(side, checking);
    return () => onChecking?.(side, false);
  }, [checking, onChecking, side]);
  useEffect(() => {
    setChecking(false);
    return () => {
      selection.current++;
    };
  }, [disabled, active]);
  async function select(files: File[]) {
    if (disabled) return;
    const version = ++selection.current;
    setChecking(true);
    let message;
    try {
      message = files.length !== 1 ? '每次请添加一张照片。' : await validateFile(files[0]);
    } catch (error) {
      message = failureFrom(error).message || '无法读取照片，请重新选择';
    }
    if (selection.current !== version) return;
    setChecking(false);
    setSelectionError(message);
    if (message) return;
    setFilename(files[0].name);
    onFile(side, files[0]);
  }
  const [expanded, setExpanded] = useState(false);
  const { remote, error, retryLoad } = useStoredPhoto(id, preview ? undefined : photoId);
  const title = customLabel || `设备${side === 'front' ? '正面' : '背面'}`;
  const label = customLabel || `${title}照片`;
  useEffect(() => {
    if (!active) return;
    const preventNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    };
    window.addEventListener('dragover', preventNavigation);
    window.addEventListener('drop', preventNavigation);
    return () => {
      window.removeEventListener('dragover', preventNavigation);
      window.removeEventListener('drop', preventNavigation);
    };
  }, [active]);
  useEffect(() => {
    setExpanded(false);
  }, [active, id, photoId, preview]);
  const src = preview || remote;
  return (
    <div
      className={`field-intake-photo${dragging && !disabled ? ' is-dragging' : ''}`}
      aria-busy={busy || checking}
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(!disabled);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
        setDragging(!disabled);
      }}
      onDragLeave={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX >= bounds.left &&
          event.clientX < bounds.right &&
          event.clientY >= bounds.top &&
          event.clientY < bounds.bottom
        )
          return;
        setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        select(Array.from(event.dataTransfer.files));
      }}
    >
      {(side !== 'supplement' || src) && (
        <div className="field-photo-heading">
          <strong>{title}</strong>
        </div>
      )}
      {src ? (
        <div className="field-photo-frame">
          <button
            data-track="staff.field.intakephotos.button.1"
            type="button"
            className="field-photo-preview"
            aria-label={`查看${label}`}
            title={progress?.error}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              setExpanded(true);
            }}
          >
            <img src={src} alt={label} draggable={false} />
          </button>
          <PhotoStatus label={label} progress={progress} saved={!!photoId} />
        </div>
      ) : (
        <button
          data-track="staff.field.intakephotos.add"
          type="button"
          className="field-photo-dropzone"
          disabled={disabled}
          aria-invalid={missing || undefined}
          aria-label={`添加${label}`}
          title={savedOriginal ? undefined : '拖拽或选择照片'}
          onClick={() => input.current?.click()}
        >
          <Image size={24} aria-hidden="true" />
          <strong>
            {dragging
              ? '松开添加'
              : error ||
                (photoId ? '照片加载中…' : missing ? '请添加照片' : customLabel || '添加照片')}
          </strong>
        </button>
      )}
      {src && !savedOriginal && (
        <div className="field-photo-caption">
          <span className="field-photo-filename" title={filename}>
            {filename}
          </span>
          <button
            data-track="staff.field.intakephotos.replace"
            type="button"
            className="field-photo-upload"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            替换照片
          </button>
        </div>
      )}
      <input
        ref={input}
        data-track="staff.field.intakephotos.input.2"
        type="file"
        hidden
        disabled={disabled}
        accept={accept}
        aria-label={label}
        onChange={(event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = '';
          if (files.length) select(files);
        }}
      />
      {selectionError && (
        <p className="field-photo-error" role="alert">
          {selectionError}
        </p>
      )}
      {checking && <small role="status">正在检查照片…</small>}
      {error && (
        <button data-track="staff.field.intakephotos.button.3" type="button" onClick={retryLoad}>
          重试加载
        </button>
      )}
      {expanded && src && (
        <Modal title={label} onClose={() => setExpanded(false)}>
          <img className="field-photo-enlarged" src={src} alt={label} />
        </Modal>
      )}
    </div>
  );
}

export function IntakePhotos({
  id,
  uploaded,
  previews,
  busy,
  progress = {},
  showMissing = false,
  onChecking,
  onFile
}: {
  id: string;
  uploaded: Record<string, string>;
  previews: Record<string, string>;
  busy: boolean;
  progress?: Record<string, PhotoProgress>;
  showMissing?: boolean;
  onChecking?: (side: string, checking: boolean) => void;
  onFile: (side: PhotoSide, file: File) => void;
}) {
  return (
    <div className="field-intake-photos" aria-label="本次设备照片">
      {(['front', 'back'] as const).map((side) => (
        <PhotoUpload
          key={side}
          id={id}
          side={side}
          photoId={uploaded[side]}
          preview={previews[side]}
          missing={showMissing && !previews[side] && !uploaded[side]}
          busy={busy}
          progress={progress[side]}
          accept="image/jpeg,image/png,image/webp"
          validateFile={intakePhotoError}
          onChecking={onChecking}
          onFile={onFile}
        />
      ))}
    </div>
  );
}
