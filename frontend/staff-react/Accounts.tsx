import type { InfiniteData, Query } from '@tanstack/react-query';
import type { PageResponse } from '../../shared/api-types.ts';
import type { StaffAccountDto, StaffProfileDto, StaffRole } from '../../shared/staff-types.ts';

export type AccountItem = StaffAccountDto & {
  revision?: number;
  actions?: { edit?: boolean; resetPassword?: boolean };
};

type AccountEditorProps = {
  onSaved: () => unknown;
  onDirty?: (dirty: boolean) => void;
  onBusy?: (busy: boolean) => void;
} & (
  | { embedded?: false; item: AccountItem; onClose: () => void }
  | { embedded: true; item: Pick<AccountItem, 'account' | 'revision'>; onClose?: never }
);
interface InvitationItem {
  studentId: string;
  expectedName?: string;
  expectedRole: StaffRole;
  homeCampus: string;
  authorizedCampuses: string[];
  status: 'open' | 'revoked' | 'activated' | 'pending' | 'approved' | 'rejected';
}
interface ActivationReviewItem extends InvitationItem {
  id: string;
  name: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewNote?: string;
  memberId?: string | null;
  memberName?: string | null;
  memberCollege?: string | null;
  memberCampus?: string | null;
}
import { failureFrom } from '../../shared/api-types.ts';
import { useContext, useEffect, useRef, useState } from 'react';
import { roleLabels, CAMPUSES } from '../../shared/constants.ts';
import { request } from './request.ts';
import { ActivityContext, Modal, Notice } from './field/ui';
import { WorkspaceSections } from './WorkspaceSections';
import { useUnsavedChanges } from './useUnsavedChanges.ts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { StaffIdentity } from './StaffIdentity';
import { RefreshTarget, useRefreshTab } from './WorkspaceToolbar.tsx';
import { listRefreshPolicy } from './query-client';
import { useWorkspaceSearch, useWorkspaceValue, useWorkspaceState } from './workspace-session';
import { MemberEditor } from './MemberEditor.tsx';
import { staffPermission } from '../../shared/staff-access.ts';

const enrollmentLabels = {
  open: '待申请',
  revoked: '资格已撤销',
  activated: '已激活',
  pending: '待审核',
  approved: '已通过',
  rejected: '已拒绝'
};
const sections = [
  { id: 'accounts', label: '账号列表' },
  { id: 'review', label: '激活审核' },
  { id: 'invites', label: '激活资格' }
];

function useStaffSearch(key: string, initial = '') {
  const [query, setQuery] = useWorkspaceSearch(key, initial);
  const [search, setSearch] = useState(query.trim());
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), query.trim() ? 250 : 0);
    return () => clearTimeout(timer);
  }, [query]);
  return { query, setQuery, search, changing: query.trim() !== search };
}

const staffListOptions = {
  ...listRefreshPolicy,
  initialPageParam: '',
  getNextPageParam: (page: PageResponse<unknown>) => page.nextCursor || undefined,
  refetchOnWindowFocus: false as const
};

function StaffListMore({
  list,
  disabled
}: {
  list: Pick<
    ReturnType<typeof useInfiniteQuery>,
    'hasNextPage' | 'isFetching' | 'isFetchingNextPage' | 'fetchNextPage'
  >;
  disabled?: boolean;
}) {
  if (!list.hasNextPage) return null;
  return (
    <footer className="members-list-footer" aria-busy={list.isFetchingNextPage}>
      <button
        data-track="staff.accounts.load-more"
        type="button"
        disabled={disabled || list.isFetching}
        onClick={() => list.fetchNextPage({ cancelRefetch: false })}
      >
        {list.isFetchingNextPage ? '加载中…' : '加载更多'}
      </button>
    </footer>
  );
}

export function Accounts({ user }: { user: StaffProfileDto }) {
  const active = useContext(ActivityContext);
  const [section, setSection] = useWorkspaceValue('accountSection', 'accounts', (value) =>
      sections.some((item) => item.id === value)
    ),
    [visited, setVisited] = useState([section]);
  return (
    <section className="accounts-workspace">
      <WorkspaceSections
        refreshable
        label="账号管理功能"
        items={sections}
        value={section}
        onChange={(id) => {
          setSection(id);
          setVisited((current) => (current.includes(id) ? current : [...current, id]));
        }}
      />
      {sections.map(
        (item) =>
          visited.includes(item.id) && (
            <ActivityContext.Provider key={item.id} value={active && section === item.id}>
              <div hidden={section !== item.id}>
                {item.id === 'accounts' ? (
                  <AccountList user={user} />
                ) : item.id === 'review' ? (
                  <ActivationReview user={user} />
                ) : (
                  <ActivationReview user={user} qualificationsOnly />
                )}
              </div>
            </ActivityContext.Provider>
          )
      )}
    </section>
  );
}

function AccountList({ user }: { user: StaffProfileDto }) {
  const active = useContext(ActivityContext);
  const { query, setQuery, search, changing } = useStaffSearch('accountSearch');
  const [selected, setSelected] = useState<AccountItem | null>(null),
    [message, setMessage] = useState('');
  const queryKey = ['/api/users', { q: search }];
  const list = useInfiniteQuery<PageResponse<AccountItem>>({
    ...staffListOptions,
    queryKey,
    enabled: active,
    refetchInterval: false
  });
  const items = [
    ...new Map(
      list.data?.pages.flatMap((page) => page.items).map((item) => [item.account, item])
    ).values()
  ];
  return (
    <>
      <div className="workspace-list-tools">
        <label>
          查找账号
          <input
            data-track="staff.accounts.input.3"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="姓名或登录账号"
          />
        </label>
        <RefreshTarget
          updatedAt={list.dataUpdatedAt}
          failed={list.isError}
          data-track="staff.accounts.button.4"
          disabled={changing || list.isFetching}
          onRefresh={() => list.refetch({ throwOnError: true, cancelRefetch: false })}
        />
        <span data-motion-value="number" role="status">
          {`${list.hasNextPage ? '已加载 ' : ''}${items.length} 个账号`}
        </span>
      </div>
      <Notice>{list.error?.message || message}</Notice>
      <section
        data-motion-list="reveal"
        className="account-list"
        aria-label="工作人员账号列表"
        aria-busy={list.isPending}
      >
        {items.map((item) => (
          <article data-motion-item="" className="field-card account-row" key={item.account}>
            <div className="account-identity">
              <strong data-motion-value="text">{item.name}</strong>
              <span data-motion-value="text">
                {item.account} · {roleLabels[item.role]}
              </span>
            </div>
            <div>
              <span className="account-label">任职身份</span>
              <StaffIdentity identities={item.identities} />
            </div>
            <div>
              <span className="account-label">校区</span>
              <span data-motion-value="text">{item.homeCampus}</span>
              <small data-motion-value="text">
                授权 {(item.authorizedCampuses || []).join('、')}
              </small>
            </div>
            <div>
              <span data-motion-value="text" className="account-state" data-state={item.status}>
                {item.status === 'disabled' ? '已停用' : '正常'}
              </span>
              <small data-motion-value="number">{item.workload || 0} 条维修记录</small>
            </div>
            <div className="account-actions">
              {item.actions?.edit ? (
                <button
                  data-track="staff.accounts.button.5"
                  disabled={changing}
                  onClick={() => setSelected(item)}
                >
                  管理账号
                </button>
              ) : (
                <small data-motion-value="text">
                  {item.protected
                    ? '系统保护账号'
                    : item.account === user.account
                      ? '本人账号'
                      : '仅可查看'}
                </small>
              )}
            </div>
          </article>
        ))}
        {!items.length && !changing && !list.isPending && !list.error && (
          <div className="field-empty">
            <strong data-motion-value="text">{query ? '没有匹配的账号' : '暂无可见账号'}</strong>
            {query && (
              <button data-track="staff.accounts.button.6" onClick={() => setQuery('')}>
                清除筛选
              </button>
            )}
          </div>
        )}
      </section>
      <StaffListMore list={list} disabled={changing} />
      {selected && (
        <AccountEditor
          item={selected}
          onClose={() => setSelected(null)}
          onSaved={() => {
            setSelected(null);
            setMessage('账号已更新，旧登录会话已撤销。');
          }}
        />
      )}
    </>
  );
}

export function AccountEditor(props: AccountEditorProps) {
  const { item, onSaved, onDirty, onBusy } = props;
  const client = useQueryClient();
  const active = useContext(ActivityContext);
  const [password, setPassword] = useState(''),
    [reset, setReset] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const lock = useRef(false);
  const [message, setMessage] = useState('');
  const dirty = props.embedded ? !!password : reset;
  function discard() {
    setPassword('');
    setReset(false);
  }
  const form = useUnsavedChanges({ dirty, active, busy, save, discard });
  useEffect(() => {
    onDirty?.(dirty);
  }, [dirty, onDirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  useEffect(() => {
    if (!active) {
      setPassword('');
      setReset(false);
    }
  }, [active]);
  async function save(event: { preventDefault(): void }) {
    event.preventDefault();
    if (lock.current || !reset || !password) return;
    lock.current = true;
    setBusy(true);
    onBusy?.(true);
    setError('');
    setMessage('');
    try {
      await request(`/api/users/${encodeURIComponent(item.account)}`, {
        method: 'PATCH',
        body: {
          revision: item.revision,
          password
        }
      });
      discard();
      setMessage('密码已重置，旧登录会话已注销。');
      if (props.embedded) {
        void client.invalidateQueries({ queryKey: ['/api/users'] });
        try {
          await onSaved();
        } catch {
          setError('账号详情更新失败，请重新打开。');
        }
        return true;
      }
      const affected = {
        predicate: (query: Query) =>
          String(query.queryKey[0]).startsWith('/api/users') ||
          String(query.queryKey[0]).startsWith('/api/members') ||
          [
            '/api/field/home',
            '/api/field/board',
            '/api/rosters/campus-week',
            '/api/attendance/day'
          ].includes(String(query.queryKey[0]))
      };
      await client.cancelQueries(affected);
      await client.invalidateQueries(affected);
      await onSaved();
      return true;
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setError(failure.message);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy?.(false);
    }
  }
  if (props.embedded) {
    return (
      <>
        {!reset ? (
          <button
            data-track="staff.accounts.input.12"
            type="button"
            disabled={busy}
            onClick={() => {
              setMessage('');
              setError('');
              setReset(true);
            }}
          >
            重置密码
          </button>
        ) : (
          <form data-track="staff.accounts.form.7" ref={form} onSubmit={save}>
            <fieldset disabled={busy} className="workspace-form-fields">
              <label>
                新登录密码
                <input
                  data-track="staff.accounts.input.13"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={128}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
              <p className="field-muted">重置后，此账号需要重新登录。</p>
              <div className="field-actions">
                <button data-track="staff.accounts.button.14" type="button" onClick={discard}>
                  取消
                </button>
                <button
                  data-track="staff.accounts.button.15"
                  className="field-primary"
                  disabled={!dirty}
                >
                  {busy ? '正在重置…' : '确认重置'}
                </button>
              </div>
            </fieldset>
          </form>
        )}
        <Notice>{error}</Notice>
        {message && <p role="status">{message}</p>}
      </>
    );
  }
  const { item: accountItem, onClose } = props;
  const content = (
    <>
      <p data-motion-value="text" className="field-muted">
        {accountItem.account} · {roleLabels[accountItem.role]} · 保存后撤销此账号已有会话。
      </p>
      <form
        data-track="staff.accounts.form.7"
        ref={form}
        className="workspace-form"
        onSubmit={save}
      >
        <fieldset disabled={busy} className="workspace-form-fields">
          <p data-motion-value="text" className="field-muted">
            额外系统授权：{accountItem.roleNames?.join('、') || '无'}
          </p>
          <StaffIdentity identities={accountItem.identities} />
          <fieldset className="workspace-campus-options workspace-campus-readonly" disabled>
            <legend>授权校区</legend>
            {CAMPUSES.map((campus) => (
              <label className="workspace-check" key={campus}>
                <input
                  data-track="staff.accounts.input.10"
                  type="checkbox"
                  disabled
                  checked={accountItem.authorizedCampuses.includes(campus)}
                />
                <span>{campus}</span>
              </label>
            ))}
          </fieldset>
          {accountItem.actions?.resetPassword && (
            <>
              <label className="workspace-check">
                <input
                  data-track="staff.accounts.input.12"
                  type="checkbox"
                  checked={reset}
                  onChange={(event) => {
                    setReset(event.target.checked);
                    setPassword('');
                  }}
                />
                同时重置密码
              </label>
              {reset && (
                <label>
                  新登录密码
                  <input
                    data-track="staff.accounts.input.13"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    maxLength={128}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </label>
              )}
            </>
          )}
        </fieldset>
        <Notice>{error}</Notice>
        <div className="field-actions">
          <button
            data-track="staff.accounts.button.14"
            type="button"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </button>
          <button
            data-track="staff.accounts.button.15"
            className="field-primary"
            disabled={busy || !dirty}
          >
            {busy ? '正在保存…' : '保存账号'}
          </button>
        </div>
      </form>
    </>
  );
  return (
    <Modal title={`管理账号 · ${accountItem.name}`} dismissible={!busy} onClose={onClose} sidePanel>
      {content}
    </Modal>
  );
}

export function ActivationReview({
  user,
  includeInvitations = false,
  qualificationsOnly = false,
  initialSearch = ''
}: {
  user: StaffProfileDto;
  includeInvitations?: boolean;
  qualificationsOnly?: boolean;
  initialSearch?: string;
}) {
  const [selectedMember, setSelectedMember] = useState<{ memberId: string; name: string } | null>(
    null
  );
  const client = useQueryClient();
  const [view, setView] = useWorkspaceState<'pending' | 'history' | 'invites'>(
    qualificationsOnly ? 'qualificationView' : 'activationView',
    (saved) =>
      !initialSearch && (saved === 'history' || (saved === 'invites' && includeInvitations))
        ? saved
        : 'pending'
  );
  const refreshTab = useRefreshTab();
  const search = useStaffSearch(
    qualificationsOnly ? 'qualificationSearch' : 'activationSearch',
    initialSearch
  );
  const invitationSearch = useStaffSearch(
    qualificationsOnly ? 'standaloneInviteSearch' : 'inviteSearch'
  );
  const history = view === 'history';
  const showInvitations = qualificationsOnly || view === 'invites';
  const active = useContext(ActivityContext);
  const [selected, setSelected] = useState<string[]>([]),
    [reviewOpen, setReviewOpen] = useState(false),
    [verified, setVerified] = useState(false),
    [note, setNote] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const lock = useRef(false);
  const exactStudent = search.search === initialSearch && /^\d{6,20}$/.test(initialSearch);
  const requestKey = [
    '/api/activation-requests',
    {
      view: history ? 'history' : 'pending',
      ...(exactStudent ? { studentId: initialSearch } : { q: search.search })
    }
  ];
  const invitationKey = ['/api/staff-whitelist', { q: invitationSearch.search }];
  const list = useInfiniteQuery<PageResponse<ActivationReviewItem>>({
    ...staffListOptions,
    queryKey: requestKey,
    enabled: active && !showInvitations,
    refetchOnReconnect: (query) =>
      !busy && !selected.length && !selectedMember && listRefreshPolicy.refetchOnReconnect(query),
    refetchInterval: (query) =>
      view === 'pending' &&
      !showInvitations &&
      !search.query.trim() &&
      !selected.length &&
      !selectedMember &&
      !busy &&
      (query.state.data?.pages.length ?? 0) <= 1
        ? 30000
        : false
  });
  const invitations = useInfiniteQuery<PageResponse<InvitationItem>>({
    ...staffListOptions,
    queryKey: invitationKey,
    enabled: active && showInvitations,
    refetchInterval: false
  });
  const currentList = showInvitations ? invitations : list;
  const changing = showInvitations ? invitationSearch.changing : search.changing;
  const items = [
    ...new Map(
      list.data?.pages.flatMap((page) => page.items).map((item) => [item.id, item])
    ).values()
  ];
  const ids = selected.filter((id) =>
    items.some((item) => item.id === id && item.status === 'pending')
  );

  function closeReview() {
    setReviewOpen(false);
    setVerified(false);
    setNote('');
  }

  function clearSelection() {
    setSelected([]);
    closeReview();
  }

  function refresh(throwOnError = true) {
    clearSelection();
    return client.resetQueries(
      { queryKey: showInvitations ? invitationKey : requestKey, exact: true },
      { throwOnError }
    );
  }

  async function update(operation: () => Promise<string>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    try {
      const feedback = await operation();
      const lists = {
        predicate: (query: Query) =>
          ['/api/activation-requests', '/api/staff-whitelist'].includes(String(query.queryKey[0]))
      };
      await client.cancelQueries(lists);
      client.setQueriesData<InfiniteData<PageResponse<ActivationReviewItem | InvitationItem>>>(
        lists,
        (data) => data && { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) }
      );
      await Promise.all([
        client.invalidateQueries(lists),
        client.invalidateQueries({ queryKey: ['/api/users'] }),
        client.invalidateQueries({ queryKey: ['/api/members'] })
      ]);
      setMessage(feedback);
    } catch (failureValue) {
      const failure = failureFrom(failureValue);
      setMessage(failure.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function review(status: 'approved' | 'rejected') {
    if (changing || !ids.length || (status === 'approved' && !verified)) return;
    return update(async () => {
      const result = await request<{ applied: string[]; conflicts: string[] }>(
        '/api/activation-requests/review',
        {
          method: 'POST',
          body: { ids, status, identityVerified: verified, reviewNote: note.trim() }
        }
      );
      clearSelection();
      return `已处理 ${result.applied.length} 条申请。${result.conflicts.length ? '部分申请已被更新，请核对最新结果。' : ''}`;
    });
  }
  function changeView(next: typeof view) {
    if (next === view) return;
    clearSelection();
    if (showInvitations !== (next === 'invites')) setMessage('');
    setView(next);
  }
  return (
    <section
      className="activation-review"
      aria-label={qualificationsOnly ? '激活资格' : '激活审核'}
    >
      <div className="activation-review-toolbar">
        {showInvitations ? (
          <input
            data-track="staff.accounts.input.23"
            className="activation-review-search"
            type="search"
            aria-label="查找激活资格"
            value={invitationSearch.query}
            onChange={(event) => invitationSearch.setQuery(event.target.value)}
            placeholder="姓名或学号"
          />
        ) : (
          <input
            className="activation-review-search"
            data-track="staff.accounts.search-activation"
            type="search"
            aria-label="查找申请"
            value={search.query}
            disabled={busy}
            placeholder="姓名或学号"
            onChange={(event) => {
              search.setQuery(event.target.value);
              clearSelection();
            }}
          />
        )}
        <RefreshTarget
          updatedAt={currentList.dataUpdatedAt}
          failed={currentList.isError}
          data-track="staff.accounts.button.16"
          disabled={
            busy || changing || currentList.isFetching || selected.length > 0 || !!selectedMember
          }
          key={JSON.stringify(showInvitations ? invitationKey : requestKey)}
          onRefresh={() => currentList.refetch({ throwOnError: true, cancelRefetch: false })}
        />
        {!qualificationsOnly && (
          <div className="activation-review-tabs" role="group" aria-label="激活审核视图">
            <button
              data-track="staff.accounts.button.26"
              type="button"
              aria-pressed={view === 'pending'}
              disabled={busy}
              {...refreshTab(view === 'pending', () => changeView('pending'))}
            >
              待审核
            </button>
            <button
              data-track="staff.accounts.button.27"
              type="button"
              aria-pressed={history}
              disabled={busy}
              {...refreshTab(view === 'history', () => changeView('history'))}
            >
              已处理
            </button>
            {includeInvitations && (
              <button
                data-track="staff.accounts.activation-qualifications"
                type="button"
                aria-pressed={view === 'invites'}
                disabled={busy}
                {...refreshTab(view === 'invites', () => changeView('invites'))}
              >
                激活资格
              </button>
            )}
          </div>
        )}
      </div>
      <Notice>{currentList.error?.message || (!reviewOpen ? message : '')}</Notice>
      {showInvitations ? (
        <InvitationList
          items={[
            ...new Map(
              invitations.data?.pages
                .flatMap((page) => page.items)
                .map((item) => [item.studentId, item])
            ).values()
          ]}
          query={invitationSearch.search}
          busy={busy || changing}
          loading={changing || invitations.isPending}
          failed={invitations.isError}
          onToggle={(item) =>
            update(async () => {
              await request(`/api/staff-whitelist/${encodeURIComponent(item.studentId)}`, {
                method: 'PATCH',
                body: { status: item.status === 'open' ? 'revoked' : 'open' }
              });
              return '激活资格已更新。';
            })
          }
        />
      ) : (
        <>
          {!history && ids.length > 0 && (
            <section className="review-selection-bar" aria-label="处理选中申请">
              <strong role="status" data-motion-value="number">
                {ids.length === 100 ? '本批已选满 100 人' : `已选 ${ids.length} 人`}
              </strong>
              <button
                data-track="staff.accounts.open-review"
                type="button"
                className="field-primary"
                disabled={busy || changing}
                onClick={() => {
                  setMessage('');
                  setReviewOpen(true);
                }}
              >
                审核所选
              </button>
            </section>
          )}
          <div
            data-motion-list="reveal"
            className="activation-review-list"
            aria-busy={list.isPending}
          >
            {items.map((item) => {
              const isPending = item.status === 'pending';
              const checked = ids.includes(item.id);
              const Identity = isPending ? 'label' : 'div';
              const { memberId } = item;
              const name = item.memberName || item.name;
              const canReviewMember = memberId && staffPermission(user, 'members.manage');
              const summary = (
                <>
                  <span className="activation-review-details">
                    <span data-motion-value="text">{item.memberCollege || '学院待补充'}</span>
                    <span className="activation-review-meta" data-motion-value="text">
                      所属 {item.memberCampus || '未设置'} · 授权{' '}
                      {item.authorizedCampuses.join('、') || '无'}
                    </span>
                    {item.memberCampus && item.memberCampus !== item.homeCampus && (
                      <span className="activation-review-difference">
                        申请校区为{item.homeCampus}
                      </span>
                    )}
                    {item.memberName && item.memberName !== item.name && (
                      <span className="activation-review-difference">申请姓名为{item.name}</span>
                    )}
                    {item.reviewNote && (
                      <span className="activation-review-meta" data-motion-value="text">
                        审核说明 · {item.reviewNote}
                      </span>
                    )}
                  </span>
                  <span className="activation-review-actions">
                    {history && (
                      <span
                        data-motion-value="text"
                        className="account-state"
                        data-state={item.status}
                      >
                        {enrollmentLabels[item.status] || '状态已更新'}
                      </span>
                    )}
                    {canReviewMember && <strong>核对资料</strong>}
                  </span>
                </>
              );
              return (
                <article
                  data-motion-item=""
                  className="activation-review-row activation-review-request"
                  data-selected={checked}
                  key={item.id}
                >
                  <Identity className="activation-review-identity">
                    {isPending && (
                      <input
                        data-track="staff.accounts.input.18"
                        type="checkbox"
                        aria-label={`选择 ${item.studentId}`}
                        disabled={busy || changing || (!checked && ids.length >= 100)}
                        checked={checked}
                        onChange={(event) => {
                          setVerified(false);
                          setSelected(
                            event.target.checked
                              ? [...ids, item.id]
                              : ids.filter((id) => id !== item.id)
                          );
                        }}
                      />
                    )}
                    <span className="activation-review-identity-text">
                      <strong data-motion-value="text">{name}</strong>
                      <span className="activation-review-meta" data-motion-value="text">
                        {item.studentId}
                      </span>
                    </span>
                  </Identity>
                  {canReviewMember ? (
                    <button
                      className="activation-review-summary"
                      data-track="staff.accounts.review-member"
                      type="button"
                      aria-label={`核对资料 · ${name}`}
                      disabled={busy || changing}
                      onClick={() => setSelectedMember({ memberId, name })}
                    >
                      {summary}
                    </button>
                  ) : (
                    <div className="activation-review-summary">{summary}</div>
                  )}
                </article>
              );
            })}
          </div>
          {selectedMember && (
            <MemberEditor
              user={user}
              member={selectedMember}
              onClose={() => setSelectedMember(null)}
              onSaved={() => refresh(false)}
            />
          )}
          {!items.length && !changing && !list.isPending && !list.error && (
            <div className="field-empty">
              <strong data-motion-value="text">
                {search.search ? '没有匹配的申请' : history ? '暂无已处理申请' : '暂无待审核申请'}
              </strong>
            </div>
          )}
          <StaffListMore list={list} disabled={busy || changing} />
          {!history && reviewOpen && ids.length > 0 && (
            <Modal
              title={`审核 ${ids.length} 条申请`}
              compact
              dismissible={!busy}
              onClose={closeReview}
              footer={
                <div className="review-decision-actions">
                  <button
                    data-track="staff.accounts.button.21"
                    type="button"
                    disabled={busy}
                    onClick={() => review('rejected')}
                  >
                    拒绝申请
                  </button>
                  <button
                    data-track="staff.accounts.button.22"
                    type="button"
                    className="field-primary"
                    disabled={busy || !verified}
                    onClick={() => review('approved')}
                  >
                    {busy ? '正在处理…' : '批准申请'}
                  </button>
                </div>
              }
            >
              <div className="review-decision">
                <label className="workspace-check">
                  <input
                    data-track="staff.accounts.input.19"
                    type="checkbox"
                    checked={verified}
                    disabled={busy}
                    onChange={(event) => setVerified(event.target.checked)}
                  />
                  我已逐一核实选中申请的本人身份
                </label>
                <textarea
                  data-track="staff.accounts.textarea.20"
                  aria-label="审核说明（选填）"
                  placeholder="审核说明（选填）"
                  rows={2}
                  maxLength={300}
                  value={note}
                  disabled={busy}
                  onChange={(event) => setNote(event.target.value)}
                />
                <Notice>{message}</Notice>
              </div>
            </Modal>
          )}
        </>
      )}
      {showInvitations && <StaffListMore list={invitations} disabled={busy || changing} />}
    </section>
  );
}

function InvitationList({
  items,
  query,
  busy,
  loading,
  failed,
  onToggle
}: {
  items: InvitationItem[];
  query: string;
  busy: boolean;
  loading: boolean;
  failed: boolean;
  onToggle(item: InvitationItem): unknown;
}) {
  return (
    <>
      <div data-motion-list="reveal" className="activation-review-list" aria-busy={loading}>
        {items.map((item) => (
          <article data-motion-item="" className="activation-review-row" key={item.studentId}>
            <div className="activation-review-identity">
              <span className="activation-review-identity-text">
                <strong data-motion-value="text">{item.expectedName || '待核实姓名'}</strong>
                <span className="activation-review-meta" data-motion-value="text">
                  {item.studentId}
                </span>
              </span>
            </div>
            <div className="activation-review-details">
              <span data-motion-value="text">{roleLabels[item.expectedRole] || '其他角色'}</span>
              <span className="activation-review-meta" data-motion-value="text">
                授权 {item.authorizedCampuses.join('、') || '无'}
              </span>
            </div>
            <div className="activation-review-actions">
              <span data-motion-value="text" className="account-state" data-state={item.status}>
                {enrollmentLabels[item.status] || '状态已更新'}
              </span>
              {item.status !== 'activated' && (
                <button
                  data-track="staff.accounts.button.25"
                  type="button"
                  disabled={busy}
                  onClick={() => onToggle(item)}
                >
                  {item.status === 'open' ? '撤销资格' : '恢复资格'}
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
      {!items.length && !loading && !failed && (
        <div className="field-empty">
          <strong data-motion-value="text">
            {query ? '没有匹配的激活资格' : '暂无激活资格记录'}
          </strong>
        </div>
      )}
    </>
  );
}
