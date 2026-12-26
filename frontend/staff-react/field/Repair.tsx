import { useCallback, useEffect, useRef, useState } from 'react';
import { Images } from 'lucide-react';
import { outcomeLabels, repairOutcomes } from '../../../shared/constants.ts';
import { Modal, Notice, Status } from './ui';
import { RepairInformation, RepairHistory } from '../RepairDetails';
import { RepairRelations } from '../RepairRelations';
import { WarrantyLookupButton } from './WarrantyLookup';
import { RepairOriginal } from '../RepairOriginal';
import { RepairAttachments } from '../RepairAttachments';
import { IntakePhotos } from './IntakePhotos';
import { useRepair } from './useRepair';
import { formatInstant } from '../../../shared/time.ts';
import { DataValue } from '../DataValue';
import { warrantyServiceCenterUrl } from '../../../shared/warranty.ts';
import { RepairToolsProvider, useRepairTools } from '../RepairTools';
import { Select } from '../SelectionControls';
import { BRANDS } from '../../../shared/student-booking.ts';
import { productSeriesForBrand } from '../../../shared/product-series.ts';

function RepairOrder({
  id,
  boardRevision,
  onOpen,
  onClose,
  sidePanel = false,
  hideWarrantyLookup = false
}: {
  id: string;
  boardRevision?: number;
  onOpen: (id: string) => void;
  onClose: () => void;
  sidePanel?: boolean;
  hideWarrantyLookup?: boolean;
}) {
  const r = useRepair({ id, boardRevision });
  const tools = useRepairTools();
  const filesTrigger = useRef<HTMLButtonElement>(null);
  const { item, busy } = r;
  const [confirmedRevision, setConfirmedRevision] = useState<number>();
  const received = confirmedRevision !== undefined && confirmedRevision === item?.revision;
  const [showMissing, setShowMissing] = useState(false);
  const intake = useRef<HTMLElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const missing = (['front', 'back'] as const).filter(
    (side) => !r.files[side] && !r.uploaded[side]
  );
  function start(receiveOnly = false) {
    if (!item?.receivedAt && missing.length) {
      setShowMissing(true);
      intake.current?.querySelector<HTMLButtonElement>('.field-photo-dropzone')?.focus();
      return;
    }
    void r.start(receiveOnly);
  }
  const failed = (['front', 'back'] as const).filter((side) => r.photoProgress[side]?.error);
  const repeated = failed.some((side) => r.photoProgress[side].repeated);
  const failedSide = failed.length === 2 ? '正反面' : failed[0] === 'front' ? '正面' : '背面';
  const retryMessage =
    repeated && !busy && r.uploadError ? `${failedSide}仍未上传，请检查网络或替换照片后重试。` : '';
  const message =
    r.error || (!failed.length && r.uploadError) || (!item?.receivedAt && retryMessage);
  useEffect(() => {
    if (message) feedback.current?.scrollIntoView({ block: 'nearest' });
  }, [message]);
  const alert = message && (
    <p ref={feedback} className="field-photo-error" role="alert">
      {message}
    </p>
  );
  const photoSummary = [
    item?.supplementalPhotoCount && `补充 ${item.supplementalPhotoCount} 张`,
    item?.studentPhotoCount && `故障 ${item.studentPhotoCount} 张`
  ]
    .filter(Boolean)
    .join(' · ');
  const [correcting, setCorrecting] = useState(false);
  const [photoChecks, setPhotoChecks] = useState<Record<string, boolean>>({});
  const onPhotoChecking = useCallback((side: string, checking: boolean) => {
    setPhotoChecks((current) => ({ ...current, [side]: checking }));
  }, []);
  const checkingPhotos = Object.values(photoChecks).some(Boolean);
  const activeBrand = item ? (!item.receivedAt && r.verification.brand.trim()) || item.brand : '';
  const verificationBrand = BRANDS.some((option) => option.value === r.verification.brand)
    ? r.verification.brand
    : 'other';
  const verificationSeriesOptions = productSeriesForBrand(r.verification.brand);
  const serviceCenterUrl = warrantyServiceCenterUrl(activeBrand);
  return (
    <Modal
      title="维修工单"
      className="repair-order-dialog"
      sidePanel={sidePanel}
      dismissible={!busy}
      onClose={() => tools?.request(null, onClose)}
    >
      {!item && alert}
      <section className="field-ticket repair-summary" aria-busy={!item}>
        <div className="repair-summary-heading">
          <h3>
            <DataValue label="设备信息">
              {item
                ? [item.brand, item.series, item.deviceModel || item.deviceType]
                    .filter(Boolean)
                    .join(' ')
                : undefined}
            </DataValue>
          </h3>
          {item ? (
            <Status value={item.status} outcome={item.outcome} />
          ) : (
            <span className="field-status">
              <DataValue label="工单状态" digits={4} />
            </span>
          )}
        </div>
        <dl className="repair-summary-fields">
          <dt>预约人</dt>
          <dd>
            <DataValue label="预约人员">
              {item ? [item.name, item.studentId].filter(Boolean).join(' · ') : undefined}
            </DataValue>
          </dd>
          <dt>预约时间</dt>
          <dd>
            <DataValue label="预约时间和校区">
              {item
                ? `${item.date} ${item.source === 'onsite' ? '现场登记' : item.timeSlot} · ${item.campus}`
                : undefined}
            </DataValue>
          </dd>
          <dt>故障</dt>
          <dd>
            <DataValue label="故障信息">
              {item ? [item.faultType, item.issue].filter(Boolean).join(' · ') : undefined}
            </DataValue>
          </dd>
          <dt>联系</dt>
          <dd>
            <DataValue label="联系方式">
              {item
                ? [item.contactValue || item.social || item.phone || '未记录', item.email]
                    .filter(Boolean)
                    .join(' ')
                : undefined}
            </DataValue>
          </dd>
          {item?.receivedAt && (
            <>
              <dt>首次接收</dt>
              <dd>
                {item.receivedByName || item.receivedBy} · {formatInstant(item.receivedAt)}
              </dd>
            </>
          )}
          {(item?.assignedToName || item?.assignedTo || item?.receivedAt) && (
            <>
              <dt>主修</dt>
              <dd>
                <DataValue label="当前主修">
                  {item.assignedToName || item.assignedTo || '尚未开始维修'}
                </DataValue>
              </dd>
            </>
          )}
          {photoSummary && (
            <>
              <dt>照片</dt>
              <dd>
                <button
                  className="repair-photo-link"
                  data-track="staff.field.repair.show-photos"
                  aria-label={`查看照片，${photoSummary}`}
                  type="button"
                  onClick={() =>
                    tools?.request('attachments', () => {
                      filesTrigger.current?.focus({ preventScroll: true });
                      filesTrigger.current?.scrollIntoView({ block: 'center' });
                    })
                  }
                >
                  <Images size={16} aria-hidden="true" />
                  {photoSummary}
                </button>
              </dd>
            </>
          )}
          <dt>工单编号</dt>
          <dd>{id}</dd>
        </dl>
        {item?.receivedAt && item.status === 'booked' && <p>设备已接收，等待维修人员确认接手。</p>}
        {r.photoBusy && item?.receivedAt && <Notice>照片仍在上传，请保持页面打开。</Notice>}
        {item?.photoDeferredBy && !r.photoBusy && (
          <Notice>首次接收照片待传，由经办人补传原图。</Notice>
        )}
      </section>
      {item && (
        <>
          {!item.canStart &&
            !item.canReceive &&
            !item.canTransfer &&
            !item.canFinish &&
            !item.canCorrect &&
            alert}
          {r.waitingForPhotos && r.canSkip && (
            <div className="field-form">
              <p>
                {r.uploadError ? '未上传的原图可稍后补传。' : '已等待 30 秒，跳过后会继续上传。'}
              </p>
              <div className="field-actions">
                <button data-track="staff.field.repair.skip-upload" onClick={r.skip}>
                  跳过等待，继续当前操作
                </button>
              </div>
            </div>
          )}
          {(item.canStart || item.canReceive) && (
            <section
              ref={intake}
              className={`field-form repair-intake${item.receivedAt ? ' repair-intake-ready' : ''}`}
              aria-label="设备接收"
            >
              {!item.receivedAt && (
                <div className="repair-intake-heading">
                  <h3>设备照片</h3>
                  <span className="repair-intake-count" role="status">
                    已准备 {2 - missing.length} / 2 张
                  </span>
                </div>
              )}
              {!item.receivedAt && (
                <IntakePhotos
                  id={id}
                  uploaded={r.uploaded}
                  previews={r.previews}
                  busy={busy || r.photoBusy}
                  progress={r.photoProgress}
                  showMissing={showMissing}
                  onChecking={onPhotoChecking}
                  onFile={r.onFile}
                />
              )}
              {alert}
              <div className="field-actions repair-intake-actions">
                {item.canStart && (
                  <button
                    data-track="staff.field.repair.button.5"
                    className="field-primary"
                    disabled={busy || checkingPhotos}
                    onClick={() => start()}
                  >
                    {busy ? '正在处理…' : item.receivedAt ? '开始维修' : '接收并开始维修'}
                  </button>
                )}
                {item.canReceive && (
                  <button
                    data-track="staff.field.repair.button.6"
                    className={!item.canStart ? 'field-primary' : undefined}
                    disabled={busy || checkingPhotos}
                    onClick={() => start(true)}
                  >
                    仅接收设备
                  </button>
                )}
                {!busy && !item.receivedAt && r.canSkip && item.canStart && (
                  <button
                    data-track="staff.field.repair.button.8"
                    disabled={checkingPhotos}
                    onClick={() => r.start(false, true)}
                  >
                    先开修，稍后补传
                  </button>
                )}
                {!busy && r.canSkip && item.canReceive && (
                  <button
                    data-track="staff.field.repair.button.7"
                    disabled={checkingPhotos}
                    onClick={() => r.start(true, true)}
                  >
                    先接收，稍后补传
                  </button>
                )}
              </div>
            </section>
          )}
          {item.canSupplement && (
            <section className="field-form">
              <h3>待传照片</h3>
              <IntakePhotos
                id={id}
                uploaded={r.uploaded}
                previews={r.previews}
                busy={busy || r.photoBusy}
                progress={r.photoProgress}
                onChecking={onPhotoChecking}
                onFile={r.onFile}
              />
              {retryMessage && (
                <p className="field-photo-error" role="alert">
                  {retryMessage}
                </p>
              )}
              <button
                data-track="staff.field.repair.button.9"
                disabled={busy || r.photoBusy || checkingPhotos}
                onClick={r.supplement}
              >
                重试补传照片
              </button>
            </section>
          )}
          {item.canTransfer && (
            <section className="field-form">
              <label className="field-check">
                <input
                  data-track="staff.field.repair.input.10"
                  type="checkbox"
                  checked={received}
                  onChange={(event) =>
                    setConfirmedRevision(event.target.checked ? item.revision : undefined)
                  }
                />
                我已实际接到设备，确认成为当前主修
              </label>
              {alert}
              <button
                data-track="staff.field.repair.button.11"
                disabled={busy || !received}
                onClick={r.handoff}
              >
                确认接手
              </button>
            </section>
          )}
          {item.status === 'completed' && (
            <section className="repair-resolution">
              <div>
                <h3>处理结果</h3>
                {item.canCorrect && (
                  <button
                    type="button"
                    data-track="staff.field.repair.correct"
                    aria-expanded={correcting}
                    disabled={busy}
                    onClick={() => setCorrecting(!correcting)}
                  >
                    {correcting ? '收起更正' : '更正结果'}
                  </button>
                )}
              </div>
              <p>
                {item.repairNote || (item.outcome && outcomeLabels[item.outcome]) || '历史未分类'}
              </p>
            </section>
          )}
          {(item.canFinish || (item.canCorrect && correcting)) && (
            <form
              data-track="staff.field.repair.form.12"
              className="field-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (item.canFinish) void r.finish();
                else
                  void r.correct().then((saved) => {
                    if (saved) setCorrecting(false);
                  });
              }}
            >
              <fieldset className="field-results">
                <legend>本次处理结果</legend>
                {repairOutcomes.map((value) => (
                  <label className="field-check" key={value}>
                    <input
                      data-track="staff.field.repair.input.13"
                      type="radio"
                      name="outcome"
                      required
                      checked={r.outcome === value}
                      onChange={() => r.setOutcome(value)}
                    />
                    {outcomeLabels[value]}
                  </label>
                ))}
              </fieldset>
              <label>
                简短处理说明
                <textarea
                  data-track="staff.field.repair.textarea.14"
                  required
                  maxLength={1000}
                  value={r.note}
                  onChange={(e) => r.setNote(e.target.value)}
                  placeholder="说明处理结果；部分解决或未解决时写清剩余问题"
                />
              </label>
              {!item.canTransfer && alert}
              <button
                data-track="staff.field.repair.button.15"
                className="field-primary"
                disabled={busy}
              >
                {item.canFinish ? '结束本次服务' : '保存结果更正'}
              </button>
            </form>
          )}
          <section className="repair-tools" aria-label="维修信息">
            <h3>维修信息</h3>
            <RepairAttachments key={`attachments-${id}`} id={id} filesTrigger={filesTrigger} />
            <div className="repair-action-row repair-information-row">
              {!item.canEdit && !item.receivedAt && item.canStart && (
                <details
                  data-track="staff.field.repair.details.1"
                  className="field-details repair-device-correction"
                >
                  <summary
                    data-track="staff.field.repair.summary.2"
                    className="repair-tool-trigger"
                  >
                    修改设备信息
                  </summary>
                  <div className="field-form-grid">
                    <label>
                      品牌
                      <Select
                        data-track="staff.field.repair.brand"
                        value={verificationBrand}
                        onChange={(event) => {
                          const brand = event.target.value === 'other' ? '' : event.target.value;
                          r.setVerification({
                            ...r.verification,
                            brand,
                            series: productSeriesForBrand(brand).includes(r.verification.series)
                              ? r.verification.series
                              : ''
                          });
                        }}
                      >
                        <option value="">请选择品牌</option>
                        {BRANDS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                        <option value="other">其它</option>
                      </Select>
                      {verificationBrand === 'other' && (
                        <>
                          <span className="repair-subfield-label">其他品牌完整名称</span>
                          <input
                            data-track="staff.field.repair.other-brand"
                            maxLength={80}
                            value={r.verification.brand}
                            onChange={(event) => {
                              const brand = event.target.value;
                              r.setVerification({
                                ...r.verification,
                                brand,
                                series: productSeriesForBrand(brand).includes(r.verification.series)
                                  ? r.verification.series
                                  : ''
                              });
                            }}
                          />
                        </>
                      )}
                    </label>
                    <label>
                      产品系列
                      <Select
                        data-track="staff.field.repair.series"
                        value={r.verification.series}
                        onChange={(event) =>
                          r.setVerification({ ...r.verification, series: event.target.value })
                        }
                      >
                        <option value="">未填写</option>
                        {!verificationSeriesOptions.includes(r.verification.series) &&
                          r.verification.series && (
                            <option value={r.verification.series}>{r.verification.series}</option>
                          )}
                        {verificationSeriesOptions.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </Select>
                    </label>
                    <label>
                      型号（未知可留空）
                      <input
                        data-track="staff.field.repair.input.4"
                        maxLength={120}
                        value={r.verification.model}
                        onChange={(e) =>
                          r.setVerification({ ...r.verification, model: e.target.value })
                        }
                      />
                    </label>
                  </div>
                </details>
              )}
              {item.canEdit && (
                <RepairInformation
                  item={item}
                  onChanged={() => {
                    void r.load();
                  }}
                />
              )}
            </div>
            {(item.repairHistory || item.original) && (
              <div className="repair-action-row repair-record-actions">
                <RepairHistory history={item.repairHistory} />
                <RepairOriginal original={item.original} />
              </div>
            )}
          </section>
          <RepairRelations
            key={id}
            item={item}
            onChanged={() => {
              void r.load();
            }}
            onOpen={onOpen}
          />
          {!hideWarrantyLookup && (item.canStart || item.canTransfer || item.canFinish) && (
            <section className="repair-tools repair-official" aria-label="官方支持">
              <h3>官方支持</h3>
              <div className="repair-action-row repair-warranty-actions">
                <WarrantyLookupButton initialBrand={activeBrand} label="查询保修状态" />
                {serviceCenterUrl && (
                  <a
                    data-track="staff.field.repair.service-center"
                    href={serviceCenterUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    className="repair-tool-trigger"
                    onClick={(event) => {
                      if (!tools) return;
                      event.preventDefault();
                      tools.request(null, () =>
                        window.open(serviceCenterUrl, '_blank', 'noopener,noreferrer')
                      );
                    }}
                  >
                    查找售后网点
                  </a>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </Modal>
  );
}

export function Repair(props: Omit<Parameters<typeof RepairOrder>[0], 'onOpen'>) {
  const [id, setId] = useState(props.id);
  return (
    <RepairToolsProvider key={id}>
      <RepairOrder
        {...props}
        id={id}
        boardRevision={id === props.id ? props.boardRevision : undefined}
        onOpen={setId}
      />
    </RepairToolsProvider>
  );
}
