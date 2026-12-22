import type { PhotoProgress } from './field/intake-upload.ts';
import { Download, Eye } from 'lucide-react';
import type { Appointment } from './field/types.ts';
import type { AttachmentDto } from '../../shared/appointment-types.ts';
import type { ItemsResponse } from '../../shared/api-types.ts';
import { failureFrom } from '../../shared/api-types.ts';
import { track } from '../../shared/telemetry-client.ts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from 'react';
import { apiBlob } from '../../shared/api.ts';
import { attachmentSize, attachmentUrl, uploadAttachments } from '../../shared/attachments.ts';
import { ActivityContext, Modal, Notice } from './field/ui';
import { PhotoUpload, useStoredPhoto } from './field/IntakePhotos';
import { supplementalPhotoError } from './field/photos';
import { useRepairTool } from './RepairTools';

const photoLabels = {
  general: '补充照片',
  student_photo: '故障照片',
  intake_front: '接收正面照片',
  intake_back: '接收背面照片'
};

function AttachmentPreview({
  id,
  file,
  onClose
}: {
  id: string;
  file: AttachmentDto;
  onClose: () => void;
}) {
  const { remote, error, retryLoad } = useStoredPhoto(id, file.id);
  const [unreadable, setUnreadable] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  return (
    <Modal title={photoLabels[file.purpose]} onClose={onClose} className="repair-photo-dialog">
      {error ? (
        <>
          <Notice>{error}</Notice>
          <button type="button" data-track="staff.repairattachments.retry" onClick={retryLoad}>
            重试加载
          </button>
        </>
      ) : !remote ? (
        <p role="status">正在加载照片…</p>
      ) : (
        <>
          {unreadable ? (
            <Notice>浏览器无法显示这张照片，请下载原图查看。</Notice>
          ) : (
            <div className="repair-photo-viewport">
              <button
                type="button"
                data-track="staff.repairattachments.zoom"
                aria-label={zoomed ? '适应窗口' : '放大照片'}
                onClick={() => setZoomed(!zoomed)}
              >
                <img
                  className={zoomed ? 'is-zoomed' : 'field-photo-enlarged'}
                  src={remote}
                  alt={file.filename}
                  onError={() => setUnreadable(true)}
                />
              </button>
            </div>
          )}
          <div className="repair-photo-caption">
            <span>{file.filename}</span>
            <a data-track="staff.repairattachments.original" download={file.filename} href={remote}>
              <Download size={16} aria-hidden="true" />
              下载原图
            </a>
          </div>
        </>
      )}
    </Modal>
  );
}

export function RepairAttachments({
  id,
  filesTrigger
}: {
  id: string;
  filesTrigger: Ref<HTMLButtonElement>;
}) {
  const active = useContext(ActivityContext);
  const filesId = useId(),
    uploadId = useId();
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(''),
    [selected, setSelected] = useState<File | null>(null),
    [preview, setPreview] = useState(''),
    [progress, setProgress] = useState<PhotoProgress | undefined>(undefined);
  const [checkingPhoto, setCheckingPhoto] = useState(false);
  const onPhotoChecking = useCallback(
    (_side: string, checking: boolean) => setCheckingPhoto(checking),
    []
  );
  const filesTool = useRepairTool('attachments');
  const uploadTool = useRepairTool('upload', {
    dirty: !!selected,
    busy: !!busy || checkingPhoto,
    save: upload,
    discard: () => {
      setSelected(null);
      setError('');
    }
  });
  useEffect(() => {
    if (!selected) {
      setPreview('');
      return;
    }
    const url = URL.createObjectURL(selected);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [selected]);
  const client = useQueryClient();
  const queryKey = [`/api/appointments/${encodeURIComponent(id)}/attachments`];
  const result = useQuery<ItemsResponse<AttachmentDto>>({
    queryKey,
    enabled: active && filesTool.open
  });
  const files = result.data?.items;
  const [viewing, setViewing] = useState<AttachmentDto | null>(null);
  const filesPanel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (filesTool.open && !result.isPending)
      filesPanel.current?.scrollIntoView({ block: 'nearest' });
  }, [filesTool.open, result.isPending]);
  async function upload() {
    if (!selected || busy || checkingPhoto) return false;
    setBusy('upload');
    setError('');
    setProgress({ label: '正在处理照片' });
    try {
      await uploadAttachments({ id }, [selected], 'general', {
        onProgress: ({ loaded, total }) =>
          setProgress({
            label: loaded >= total ? '正在保存' : '正在上传',
            value: Math.min(99, Math.floor((loaded / Math.max(1, total)) * 100))
          })
      });
      setSelected(null);
      const detailKey = [`/api/field/appointments/${encodeURIComponent(id)}`];
      // Only this photo changed. Keep the original freshness window for the rest of the order.
      client.setQueryData<Appointment>(
        detailKey,
        (item) =>
          item && { ...item, supplementalPhotoCount: (item.supplementalPhotoCount ?? 0) + 1 },
        { updatedAt: client.getQueryState(detailKey)?.dataUpdatedAt }
      );
      await client.invalidateQueries({ queryKey });
      return true;
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setError(failure.message);
      return false;
    } finally {
      setBusy('');
      setProgress(undefined);
    }
  }
  async function download(file: AttachmentDto) {
    if (busy) return;
    setBusy(file.id);
    setError('');
    try {
      const url = URL.createObjectURL(await apiBlob(attachmentUrl(id, file.id)));
      const link = document.createElement('a');
      link.setAttribute('data-track', 'staff.repairattachments.dynamic.download');
      link.href = url;
      link.download = file.filename;
      link.click();
      track('flow.result', { control: 'staff.repairattachments.dynamic.download', result: 'ok' });
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setError(failure.message);
    } finally {
      setBusy('');
    }
  }
  return (
    <section className="repair-attachments repair-action-row" aria-label="附件与设备照片">
      <button
        data-track="staff.repairattachments.button.1"
        ref={filesTrigger}
        type="button"
        className="repair-tool-trigger"
        aria-expanded={filesTool.open}
        aria-controls={filesId}
        disabled={!!busy}
        onClick={filesTool.toggle}
      >
        查看照片与附件
      </button>
      <button
        data-track="staff.repairattachments.button.2"
        type="button"
        className="repair-tool-trigger"
        aria-expanded={uploadTool.open}
        aria-controls={uploadId}
        disabled={!!busy}
        onClick={uploadTool.toggle}
      >
        补充照片
      </button>
      <Notice>{error}</Notice>
      {filesTool.open && (
        <div ref={filesPanel} id={filesId} className="repair-attachment-list repair-control-panel">
          <Notice>{result.error?.message}</Notice>
          {result.error && (
            <button data-track="staff.repairattachments.button.3" onClick={() => result.refetch()}>
              重试读取附件
            </button>
          )}
          {result.isPending && !result.error && <p role="status">正在读取附件…</p>}
          {files ? (
            files.length ? (
              <ul className="record-attachments">
                {files.map((file) => {
                  const isPhoto = file.mimeType.startsWith('image/');
                  const Icon = isPhoto ? Eye : Download;
                  return (
                    <li data-motion-item="" key={file.id}>
                      <button
                        type="button"
                        data-track="staff.repairattachments.button.4"
                        disabled={!!busy}
                        aria-haspopup={isPhoto ? 'dialog' : undefined}
                        onClick={() => (isPhoto ? setViewing(file) : download(file))}
                      >
                        <span>{busy === file.id ? '正在读取…' : file.filename}</span>
                        <small data-motion-value="text">
                          {isPhoto && `${photoLabels[file.purpose]} · `}
                          {attachmentSize(file.size)}
                        </small>
                        <Icon size={16} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="field-muted">暂无可用附件。</p>
            )
          ) : null}
        </div>
      )}
      {viewing && filesTool.open && active && (
        <AttachmentPreview id={id} file={viewing} onClose={() => setViewing(null)} />
      )}
      {uploadTool.open && (
        <form
          data-track="staff.repairattachments.form.5"
          id={uploadId}
          className="repair-attachment-upload repair-control-panel"
          ref={uploadTool.form}
          onSubmit={async (event) => {
            event.preventDefault();
            if (await upload()) uploadTool.finish('attachments');
          }}
        >
          <PhotoUpload
            id={id}
            side="supplement"
            label="补充照片"
            preview={preview}
            busy={!!busy}
            progress={progress}
            accept="image/*"
            validateFile={supplementalPhotoError}
            onChecking={onPhotoChecking}
            onFile={(_side, file) => setSelected(file)}
          />
          <div className="repair-panel-actions">
            <button
              data-track="staff.repairattachments.cancel"
              type="button"
              disabled={!!busy}
              onClick={uploadTool.cancel}
            >
              取消
            </button>
            <button
              data-track="staff.repairattachments.button.7"
              className="field-primary"
              disabled={!selected || !!busy || checkingPhoto}
            >
              {busy === 'upload' ? '正在上传…' : '确认上传照片'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
