import type { InfiniteData, Query } from '@tanstack/react-query';
import type { PageResponse } from '../../shared/api-types.ts';
import type { MemberDto, StaffRole, StaffProfileDto } from '../../shared/staff-types.ts';
import { Select } from './SelectionControls.tsx';
import { RefreshTarget } from './WorkspaceToolbar.tsx';
import { listRefreshPolicy } from './query-client';
import { useWorkspaceSearch, useWorkspaceValue } from './workspace-session';
import { DataValue } from './DataValue';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { ActivityContext } from './field/ui';
import { MemberEditor } from './MemberEditor.tsx';
import { staffPermission } from '../../shared/staff-access.ts';
import { MemberImport } from './MemberImport.tsx';
import { EducationImport } from './EducationImport.tsx';
import { StaffIdentity } from './StaffIdentity';
import { MemberCreate } from './MemberCreate.tsx';
import { preferredCampus } from './campus-preference.ts';
import { dutyCampusName } from '../../shared/duty.ts';

interface MemberListItem extends MemberDto {
  primaryDepartment?: string;
  role?: StaffRole | '';
  activationStatus?: string;
}

const memberStatuses = {
  pending: '待审核',
  awaiting: '待申请',
  enabled: '正常',
  suspended: '已停用',
  revoked: '激活资格已撤销',
  unset: '待开通'
};

function memberStatus(item: MemberListItem) {
  if (item.status === 'inactive') return 'suspended';
  if (item.account) return 'enabled';
  const activation = item.activationStatus;
  return activation === 'pending' || activation === 'awaiting' || activation === 'revoked'
    ? activation
    : 'unset';
}

export function Members({
  user,
  onReview
}: {
  user: StaffProfileDto;
  onReview?: (studentId: string) => void;
}) {
  const active = useContext(ActivityContext);
  const client = useQueryClient();
  const [q, setQ] = useWorkspaceSearch('memberSearch');
  const [search, setSearch] = useState(q.trim());
  const campuses = (user.authorizedCampuses || []).map((name) =>
    name === '南湖' ? 'campus-nanhu' : name === '浑南' ? 'campus-hunnan' : name
  );
  const [campus, setCampus] = useWorkspaceValue(
    'memberCampus',
    preferredCampus(user, campuses),
    (value) => !value || campuses.includes(value)
  );
  const [status, setStatus] = useWorkspaceValue('memberStatus', '', (value) =>
    Object.hasOwn(memberStatuses, value)
  );
  const allParams = { q: '', homeCampusId: '', status: '' };
  const complete = client.getQueryData<InfiniteData<PageResponse<MemberListItem>>>([
    '/api/members',
    allParams
  ]);
  const localFilters = !search && complete && !complete.pages.at(-1)?.nextCursor;
  const params = localFilters ? allParams : { q: search, homeCampusId: campus, status };
  const [selected, setSelected] = useState<
    (Pick<MemberListItem, 'memberId' | 'name'> & Partial<MemberListItem>) | null
  >(null);
  const [importing, setImporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [educationImporting, setEducationImporting] = useState(false);
  const list = useInfiniteQuery<PageResponse<MemberListItem>>({
    queryKey: ['/api/members', params],
    enabled: active,
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor || undefined,
    ...listRefreshPolicy,
    refetchInterval: false
  });
  const error = list.error?.message;
  const busy = list.isPending;
  const items = [
    ...new Map(
      (list.data?.pages.flatMap((page) => page.items) || []).map((item) => [item.memberId, item])
    ).values()
  ].filter(
    (item) =>
      !localFilters ||
      ((!campus || item.homeCampusId === campus) && (!status || memberStatus(item) === status))
  );
  const load = async () => {
    const affected = {
      predicate: (query: Query) =>
        String(query.queryKey[0]).startsWith('/api/members') ||
        [
          '/api/users',
          '/api/staff-whitelist',
          '/api/activation-requests',
          '/api/rosters/campus-week',
          '/api/attendance/day',
          '/api/field/home',
          '/api/field/board',
          '/api/attendance/volunteer-report',
          '/api/attendance/matrix'
        ].includes(String(query.queryKey[0]))
    };
    await client.cancelQueries(affected);
    return client.invalidateQueries(affected);
  };
  const sentinel = useRef<HTMLElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), q.trim() ? 250 : 0);
    return () => clearTimeout(timer);
  }, [q]);

  useLayoutEffect(() => {
    if (
      !active ||
      busy ||
      list.isFetching ||
      error ||
      !list.hasNextPage ||
      !list.data ||
      !sentinel.current
    )
      return;
    let observing = true;
    const observer = new IntersectionObserver(
      (entries) => {
        // Recheck live geometry: queued intersections can describe the shorter
        // previous filter, especially when the mobile viewport changes.
        if (
          observing &&
          entries.some((entry) => entry.isIntersecting) &&
          (sentinel.current?.getBoundingClientRect().top ?? Infinity) <= window.innerHeight * 3
        )
          void list.fetchNextPage({ cancelRefetch: false });
      },
      { rootMargin: `${window.innerHeight * 2}px 0px` }
    );
    observer.observe(sentinel.current);
    return () => {
      observing = false;
      observer.disconnect();
    };
  }, [
    active,
    busy,
    list.isFetching,
    error,
    list.hasNextPage,
    list.data,
    params.q,
    params.homeCampusId,
    params.status
  ]);

  return (
    <section className="react-members-page">
      {error && (
        <p data-motion-value="text" className="react-error" role="alert">
          {error}
        </p>
      )}
      <div className="members-workspace">
        <div className="members-panel-heading">
          <span className="members-result-count" role="status">
            已显示{' '}
            <DataValue label="已显示成员数量">{list.data ? items.length : undefined}</DataValue>{' '}
            名成员
          </span>
          <div className="members-list-actions">
            {staffPermission(user, 'members.manage') && (
              <>
                {staffPermission(user, 'accounts.manage') && (
                  <button
                    data-track="staff.members.button.4"
                    className="react-primary"
                    onClick={() => setCreating(true)}
                  >
                    新增人员
                  </button>
                )}
                <button data-track="staff.members.button.5" onClick={() => setImporting(true)}>
                  批量导入
                </button>
                <button
                  data-track="staff.members.button.6"
                  onClick={() => setEducationImporting(true)}
                >
                  批量补学院
                </button>
              </>
            )}
            <RefreshTarget
              updatedAt={list.dataUpdatedAt}
              failed={list.isError}
              disabled={q.trim() !== search || list.isFetchingNextPage}
              data-track="staff.members.button.7"
              key={JSON.stringify([search, campus, status])}
              onRefresh={() => list.refetch({ throwOnError: true, cancelRefetch: false })}
            />
          </div>
        </div>
        <div className="members-filter-grid">
          <label>
            查找成员
            <input
              data-track="staff.members.input.1"
              type="search"
              aria-label="搜索成员"
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="姓名、学号、账号或部门"
            />
          </label>
          <label>
            所属校区
            <Select
              data-track="staff.members.select.2"
              aria-label="筛选成员校区"
              value={campus}
              onChange={(event) => setCampus(event.target.value)}
            >
              <option value="">全部校区</option>
              {campuses.map((id: string) => (
                <option key={id} value={id}>
                  {dutyCampusName(id) || id}
                </option>
              ))}
            </Select>
          </label>
          <label>
            人员状态
            <Select
              data-track="staff.members.select.3"
              aria-label="筛选人员状态"
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              <option value="">全部状态</option>
              {Object.entries(memberStatuses).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
        </div>
        <div className="react-table members-results" aria-busy={busy}>
          <div className="react-row react-row-head">
            <span>成员</span>
            <span>校区</span>
            <span>状态</span>
            <span>部门 / 学院</span>
            <span>操作</span>
          </div>
          {items.map((item) => (
            <div
              data-motion-item={item.memberId}
              className="react-row"
              key={item.memberId}
              onClick={(event) => {
                if (!(event.target as HTMLElement).closest('button,a')) setSelected(item);
              }}
            >
              <span className="react-member-identity">
                <strong data-motion-value="text">{item.name}</strong>
                <StaffIdentity identities={item.identities} />
                <small data-motion-value="text">
                  {item.studentId || item.account || '未关联登录账号'}
                </small>
              </span>
              <span data-motion-value="text" data-label="所属校区">
                {item.homeCampusId === 'campus-hunnan'
                  ? '浑南'
                  : item.homeCampusId === 'campus-nanhu'
                    ? '南湖'
                    : '未设校区'}
              </span>
              <span data-label="状态">
                {onReview &&
                item.studentId &&
                item.status === 'active' &&
                !item.account &&
                item.activationStatus === 'pending' ? (
                  <button
                    data-track="staff.members.open-activation-review"
                    type="button"
                    className="react-member-status member-review-link"
                    aria-label={`审核 ${item.name} 的激活申请`}
                    onClick={() => onReview(item.studentId!)}
                  >
                    <span>待审核</span>
                  </button>
                ) : (
                  <span
                    data-motion-value="text"
                    className={`react-member-status ${item.status === 'active' && item.account ? 'is-active' : ''}`}
                  >
                    {memberStatuses[memberStatus(item)]}
                  </span>
                )}
              </span>
              <span className="member-organization" data-label="部门 / 学院">
                <span data-motion-value="text">{item.primaryDepartment || '未设部门'}</span>
                {item.college && <small data-motion-value="text">{item.college}</small>}
              </span>
              <span className="members-row-action">
                <button data-track="staff.members.button.8" onClick={() => setSelected(item)}>
                  人员详情
                </button>
              </span>
            </div>
          ))}
          {!busy && !items.length && !error && (
            <div className="members-empty">
              <h2>没有找到成员</h2>
              {(q || campus || status) && (
                <button
                  data-track="staff.members.button.9"
                  onClick={() => {
                    setQ('');
                    setCampus('');
                    setStatus('');
                  }}
                >
                  清除筛选
                </button>
              )}
            </div>
          )}
        </div>
        <footer ref={sentinel} className="members-list-footer" aria-busy={list.isFetchingNextPage}>
          {list.hasNextPage && (
            <button
              data-track="staff.members.button.10"
              disabled={list.isFetching}
              onClick={() => list.fetchNextPage({ cancelRefetch: false })}
            >
              加载更多
            </button>
          )}
        </footer>
      </div>
      {selected && (
        <MemberEditor
          user={user}
          member={selected}
          onClose={() => setSelected(null)}
          onSaved={() => load()}
        />
      )}
      {creating && (
        <MemberCreate
          user={user}
          onClose={() => setCreating(false)}
          onSaved={() => load()}
          onExisting={setSelected}
        />
      )}
      {importing && (
        <MemberImport user={user} onClose={() => setImporting(false)} onSaved={() => load()} />
      )}
      {educationImporting && (
        <EducationImport onClose={() => setEducationImporting(false)} onSaved={() => load()} />
      )}
    </section>
  );
}
