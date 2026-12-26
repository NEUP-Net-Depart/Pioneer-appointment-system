import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import {
  archiveIdentities,
  archivePeriod,
  archiveSources,
  archiveStatuses
} from '../../shared/archive.ts';
import { outcomeLabels } from '../../shared/constants.ts';
import { FAULT_TYPES } from '../../shared/student-booking.ts';
import { validDate } from '../../shared/time.ts';
import { Modal, Notice } from './field/ui';
import { Select, DatePicker } from './SelectionControls';
import { downloadArchive } from './archive-download';
import './archive.css';

type Selection = Record<string, string[]>;
type Props = {
  campuses: { id: string; name: string }[];
  campus: string;
  onClose: () => void;
  current?: { period: string; month: string; count: number; download: () => void };
};
const presets = {
  month: '本月',
  term: '本学期',
  previousTerm: '上学期',
  schoolYear: '本学年',
  previousYear: '上学年'
};

export function ArchiveDialog({ campuses, campus, onClose, current }: Props) {
  const [selected, setSelected] = useState<Selection>({});
  const [site, setSite] = useState(campus);
  const [search, setSearch] = useState('');
  const initialDates = current?.month
    ? archivePeriod(current.period, current.month + '-01')
    : archivePeriod('term');
  const initialPeriod = current?.month
    ? Object.keys(presets).find((key) => {
        const range = archivePeriod(key);
        return range.first === initialDates.first && range.last === initialDates.last;
      }) || 'custom'
    : 'term';
  const [period, setPeriod] = useState(initialPeriod);
  const [dates, setDates] = useState(initialDates);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const task = useRef<AbortController | null>(null);
  const busy = count !== null;
  const title = current ? '考勤记录' : '预约记录';
  const departments = useQuery<{ id: string; name: string }[]>({
    queryKey: ['/api/export/departments'],
    enabled: !!current,
    staleTime: 300000,
    refetchInterval: false
  });
  useEffect(() => () => task.current?.abort(), []);
  function close() {
    task.current?.abort();
    onClose();
  }
  function choose(value: string) {
    setPeriod(value);
    if (value !== 'custom') setDates(archivePeriod(value));
  }
  function reset() {
    setSelected({});
    setSite(campus);
    setSearch('');
    setPeriod(initialPeriod);
    setDates(initialDates);
    setError('');
  }
  const groups: [string, string, Record<string, string>][] = current
    ? [
        [
          'departments',
          '部门',
          Object.fromEntries((departments.data || []).map((unit) => [unit.id, unit.name]))
        ],
        ['identities', '身份', archiveIdentities]
      ]
    : [
        ['statuses', '工单状态', archiveStatuses],
        ['sources', '预约来源', archiveSources],
        ['faults', '故障类型', Object.fromEntries(FAULT_TYPES.map((type) => [type, type]))],
        ['outcomes', '维修结果', outcomeLabels]
      ];
  async function submit() {
    if (task.current) return;
    if (
      period !== 'all' &&
      (!validDate(dates.first) || !validDate(dates.last) || dates.last < dates.first)
    ) {
      setError('请选择有效的起止日期');
      return;
    }
    const controller = new AbortController();
    task.current = controller;
    setCount(0);
    setError('');
    const name = campuses.find((item) => item.id === site)?.name || '全部授权校区';
    const when = dates.first ? dates.first + ' 至 ' + dates.last : '全部时间';
    const filters = groups.flatMap(([key, label, options]) =>
      selected[key]?.length
        ? [label + '：' + selected[key].map((value) => options[value]).join('、')]
        : []
    );
    if (search.trim()) filters.push('搜索：' + search.trim());
    try {
      await downloadArchive(
        current ? 'attendance' : 'appointments',
        {
          ...dates,
          ...selected,
          ...(current ? { campusId: site } : { campus: site, search })
        },
        title + '_' + name + '_' + when,
        [title, name, when, ...filters].join(' · '),
        controller.signal,
        setCount
      );
      if (!controller.signal.aborted) onClose();
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : '导出失败，请重试');
    } finally {
      task.current = null;
      setCount(null);
    }
  }
  return (
    <Modal
      title={'导出' + title}
      className="archive-dialog"
      onClose={close}
      showCloseButton={false}
      footer={
        <div className="archive-actions">
          <button type="button" data-track="staff.archive.cancel" onClick={close}>
            取消
          </button>
          <button
            type="button"
            data-track="staff.archive.confirm"
            className="field-primary"
            disabled={busy}
            onClick={submit}
          >
            {busy ? (count ? '已读取 ' + count + ' 条' : '正在生成…') : '导出 Excel'}
          </button>
        </div>
      }
    >
      <div className="archive-fields" aria-busy={busy}>
        <div className="archive-tools">
          <strong>{campuses.length === 1 ? campuses[0].name + '校区' : '导出范围'}</strong>
          <button data-track="staff.archive.reset" disabled={busy} onClick={reset}>
            重置
          </button>
        </div>
        <div className="archive-pair">
          {campuses.length > 1 && (
            <Select
              data-track="staff.archive.campus"
              aria-label="校区"
              value={site}
              disabled={busy}
              onChange={(event) => setSite(event.target.value)}
            >
              <option value="">全部授权校区</option>
              {campuses.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}校区
                </option>
              ))}
            </Select>
          )}
          <Select
            data-track="staff.archive.period"
            aria-label="时间范围"
            value={period}
            disabled={busy}
            onChange={(event) => choose(event.target.value)}
          >
            {!current && <option value="all">全部时间</option>}
            {Object.entries(presets).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
            <option value="custom">自定义日期</option>
          </Select>
        </div>
        {period !== 'all' && (
          <div className="archive-pair">
            {(['first', 'last'] as const).map((key) => (
              <DatePicker
                key={key}
                data-track="staff.archive.date"
                label={key === 'first' ? '开始日期' : '结束日期'}
                disabled={busy}
                value={dates[key]}
                onChange={(event) => {
                  setPeriod('custom');
                  setDates({ ...dates, [key]: event.target.value });
                }}
              />
            ))}
          </div>
        )}
        {!current && (
          <input
            data-track="staff.archive.search"
            type="search"
            disabled={busy}
            aria-label="搜索工单"
            placeholder="预约编号、姓名或学号"
            maxLength={120}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        )}
        <div>
          {groups.map(([key, label, options]) => {
            const values = selected[key] || [];
            return (
              <details data-track="staff.archive.group" className="archive-group" key={key}>
                <summary data-track="staff.archive.summary">
                  <span>{label}</span>
                  <span>
                    {values.length ? values.map((value) => options[value]).join('、') : '全部'}
                  </span>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <div className="archive-options">
                  {Object.entries(options).map(([id, name]) => (
                    <button
                      type="button"
                      data-track="staff.archive.option"
                      disabled={busy}
                      key={id}
                      aria-pressed={values.includes(id)}
                      onClick={() =>
                        setSelected({
                          ...selected,
                          [key]: values.includes(id)
                            ? values.filter((value) => value !== id)
                            : [...values, id]
                        })
                      }
                    >
                      {name}
                    </button>
                  ))}
                </div>
                {key === 'departments' && !departments.data && (
                  <span>{departments.isError ? '部门加载失败，请重新打开' : '正在加载…'}</span>
                )}
              </details>
            );
          })}
        </div>
        {current && current.count > 0 && (
          <button
            className="archive-legacy"
            data-track="staff.history.export"
            disabled={busy}
            onClick={() => {
              current.download();
              onClose();
            }}
          >
            另存原月表（{current.month} · 按列表筛选）
          </button>
        )}
        <Notice>{error}</Notice>
      </div>
    </Modal>
  );
}
