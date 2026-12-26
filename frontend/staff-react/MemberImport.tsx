import { dutyCampusName } from '../../shared/duty.ts';

type ImportStatus = 'created' | 'updated' | 'skipped' | 'conflict';
import type { OrganizationUnitDto, StaffProfileDto } from '../../shared/staff-types.ts';
import type { ItemsResponse } from '../../shared/api-types.ts';

interface MemberImportView {
  previewToken: string;
  summary: Record<ImportStatus, number>;
  items: {
    studentId: string;
    name: string;
    memberId?: string;
    status: ImportStatus;
    changes: { field: string; label: string; before?: string; after?: string }[];
    conflicts: string[];
  }[];
}
import { failureFrom } from '../../shared/api-types.ts';
import { track } from '../../shared/telemetry-client.ts';
import { Select } from './SelectionControls.tsx';
import { useQuery } from '@tanstack/react-query';
import { useContext, useRef, useState } from 'react';
import { request } from './request.ts';
import { ActivityContext, Modal, Notice } from './field/ui';
import { MemberSetup, newMemberSetup } from './MemberSetup.tsx';

const templates = {
  basic: { label: '基础名单', header: '学号,姓名' },
  education: { label: '含校区和学籍', header: '学号,姓名,校区,学院,专业' },
  appointments: { label: '含部门和任职', header: '学号,姓名,校区,部门,职位' },
  complete: {
    label: '完整导入',
    header: '学号,姓名,校区,学院,专业,部门,职位'
  },
  roster: {
    label: '原始成员名单',
    header:
      '序号,校区,部门,职位,姓名,性别,民族,政治面貌,学号,学院,专业,手机号,QQ号,Github用户名,Github绑定邮箱'
  }
};
type Template = keyof typeof templates;
const isTemplateOnly = (text: string) =>
  !text.trim() || Object.values(templates).some(({ header }) => text.trim() === header);
const statusLabels = { created: '新增', updated: '更新', skipped: '跳过', conflict: '冲突' };
const display = (value?: string) => dutyCampusName(value) || value || '未设置';

export function MemberImport({
  user,
  initialCsv = '',
  onClose,
  onSaved
}: {
  user: StaffProfileDto;
  initialCsv?: string;
  onClose: () => void;
  onSaved: () => unknown;
}) {
  const [setup, setSetup] = useState(() => newMemberSetup(user));
  const [csv, setCsv] = useState(initialCsv || `${templates.basic.header}\n`),
    [template, setTemplate] = useState<Template>('basic'),
    [showTemplateHeader, setShowTemplateHeader] = useState(false),
    [showDefaults, setShowDefaults] = useState(false),
    [fileName, setFileName] = useState(''),
    [replaceHomeCampus, setReplaceHomeCampus] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const departmentsQuery = useQuery<ItemsResponse<OrganizationUnitDto>>({
    queryKey: ['/api/organization/departments'],
    enabled: useContext(ActivityContext) && showDefaults,
    staleTime: 5 * 60000,
    refetchInterval: false
  });
  const departments = departmentsQuery.data?.items || [];
  const [preview, setPreview] = useState<MemberImportView | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [done, setDone] = useState<MemberImportView | null>(null);
  const lock = useRef(false),
    requestId = useRef(crypto.randomUUID());

  async function submit(confirm = false) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const data = await request<MemberImportView>('/api/members/import', {
        method: 'POST',
        body: {
          csv,
          defaults: showDefaults
            ? {
                homeCampusId: setup.homeCampusId,
                departmentId: setup.departmentId,
                positionCode: setup.positionCode
              }
            : { homeCampusId: newMemberSetup(user).homeCampusId },
          homeCampusAction: showDefaults && replaceHomeCampus ? 'replace' : 'preserve',
          confirm,
          ...(confirm ? { previewToken: preview?.previewToken } : {}),
          requestId: requestId.current
        }
      });
      if (confirm) {
        setDone(data);
        onSaved();
      } else setPreview(data);
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setError(failure.message);
      if (failure.status === 409) setPreview(null);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function download() {
    const link = document.createElement('a'),
      url = URL.createObjectURL(
        new Blob(['\uFEFF' + templates[template].header + '\r\n'], {
          type: 'text/csv;charset=utf-8'
        })
      );
    link.setAttribute('data-track', 'staff.memberimport.dynamic.download');
    link.href = url;
    link.download = `members-${template}.csv`;
    link.click();
    track('flow.result', { control: 'staff.memberimport.dynamic.download', result: 'ok' });
    URL.revokeObjectURL(url);
  }
  return (
    <Modal title="批量导入人员" dismissible={!busy} onClose={onClose}>
      <Notice>{error || departmentsQuery.error?.message}</Notice>
      {done ? (
        <>
          <h3>导入完成</h3>
          <p role="status">
            新增 {done.summary?.created || 0} 人 · 更新 {done.summary?.updated || 0} 人 · 跳过{' '}
            {done.summary?.skipped || 0} 人
          </p>
          <div className="member-import-preview">
            {done.items?.map((item) => (
              <p key={item.studentId}>
                {item.name} · {item.studentId} · {statusLabels[item.status]}
              </p>
            ))}
          </div>
          <button
            data-track="staff.memberimport.button.1"
            className="react-primary"
            onClick={onClose}
          >
            完成
          </button>
        </>
      ) : !preview ? (
        <div className="member-import-form">
          <div className="member-import-file-tools">
            <Select
              aria-label="CSV 模板"
              data-track="staff.memberimport.select.4"
              value={template}
              disabled={busy}
              onChange={(event) => {
                const next = event.target.value as Template;
                setTemplate(next);
                const canFill = !fileName && isTemplateOnly(csv);
                setShowTemplateHeader(!canFill);
                if (canFill) setCsv(`${templates[next].header}\n`);
              }}
            >
              {Object.entries(templates).map(([id, item]) => (
                <option value={id} key={id}>
                  {item.label}
                </option>
              ))}
            </Select>
            <button data-track="staff.memberimport.button.5" disabled={busy} onClick={download}>
              下载 CSV 模板
            </button>
            <button
              data-track="staff.memberimport.choose-file"
              type="button"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              选择 CSV 文件
            </button>
            <input
              ref={fileInput}
              hidden
              data-track="staff.memberimport.input.6"
              type="file"
              accept=".csv,text/csv"
              disabled={busy}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                if (file.size > 1024 * 1024) {
                  setError('CSV 文件不能超过 1 MB');
                  return;
                }
                try {
                  setCsv(await file.text());
                  setFileName(file.name);
                  setError('');
                } catch {
                  setError('文件读取失败，请重新选择');
                }
              }}
            />
          </div>
          {showTemplateHeader && (
            <label>
              模板表头
              <input
                data-track="staff.memberimport.template-header"
                readOnly
                value={templates[template].header}
                onFocus={(event) => event.target.select()}
              />
            </label>
          )}
          <label>
            {fileName || '粘贴 Excel 或 CSV 名单'}
            <textarea
              data-track="staff.memberimport.textarea.7"
              rows={8}
              value={csv}
              disabled={busy}
              placeholder={templates[template].header}
              onChange={(event) => {
                setCsv(event.target.value);
                setFileName('');
              }}
            />
          </label>
          {showDefaults && (
            <section
              className="member-import-defaults"
              id="member-import-defaults"
              aria-label="批量默认值"
            >
              <p>逐行填写优先，留空时使用默认值。</p>
              <MemberSetup
                bulkImport
                value={setup}
                onChange={setSetup}
                departments={departments}
                disabled={busy}
              />
              <label className="workspace-check">
                <input
                  data-track="staff.memberimport.input.2"
                  type="checkbox"
                  checked={replaceHomeCampus}
                  disabled={busy}
                  onChange={(event) => setReplaceHomeCampus(event.target.checked)}
                />
                <span>空白校区也覆盖已有档案</span>
              </label>
            </section>
          )}
          <div className="field-actions">
            <button
              data-track="staff.memberimport.defaults"
              type="button"
              aria-expanded={showDefaults}
              aria-controls="member-import-defaults"
              disabled={busy}
              onClick={() => setShowDefaults(!showDefaults)}
            >
              {showDefaults ? '不使用批量设置' : '设置批量默认值'}
            </button>
            <button
              data-track="staff.memberimport.button.8"
              className="react-primary"
              disabled={busy || isTemplateOnly(csv)}
              onClick={() => submit()}
            >
              {busy ? '正在校验…' : '预览并核对'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <p role="status">
            新增 {preview.summary.created} 人 · 更新 {preview.summary.updated} 人 · 跳过{' '}
            {preview.summary.skipped} 人 · 冲突 {preview.summary.conflict} 人
          </p>
          <div className="member-import-preview">
            {[...preview.items]
              .sort(
                (first, second) =>
                  Number(second.status === 'conflict') - Number(first.status === 'conflict')
              )
              .map((item) => (
                <article className="react-binding" key={item.studentId}>
                  <strong>
                    {item.name} · {item.studentId} · {statusLabels[item.status]}
                  </strong>
                  {item.changes.map((change, index: number) => (
                    <p key={index}>
                      {change.label}：{display(change.before)} → {display(change.after)}
                    </p>
                  ))}
                  {item.conflicts.map((conflict) => (
                    <p className="react-error" key={conflict}>
                      {conflict}
                    </p>
                  ))}
                  {item.status === 'skipped' && <p>资料、任职和授权均无变化</p>}
                </article>
              ))}
          </div>
          <div className="field-actions">
            <button
              data-track="staff.memberimport.button.9"
              disabled={busy}
              onClick={() => setPreview(null)}
            >
              返回修改
            </button>
            <button
              data-track="staff.memberimport.button.10"
              className="react-primary"
              disabled={busy || preview.summary.conflict > 0}
              onClick={() => submit(true)}
            >
              {busy ? '正在导入…' : '确认差异并导入'}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
