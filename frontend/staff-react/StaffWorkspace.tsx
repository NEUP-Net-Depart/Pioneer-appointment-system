import { failureFrom } from '../../shared/api-types.ts';
import type { WorkspaceEntry } from './workspace-navigation.ts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Github } from 'lucide-react';
import { Modal } from './field/ui';
import { WorkspaceLauncher } from './WorkspaceLauncher';
import { WorkspaceIcon } from './WorkspaceIcon';
import { PullRefresh } from '../PullRefresh';
import { RefreshContext, usePageRefresh } from './WorkspaceToolbar';
import { groupWorkspaceEntries, mobileWorkspaceEntries } from './workspace-navigation.ts';
import { pendingEditors } from './useUnsavedChanges.ts';
import { UnsavedChangesDialog } from './UnsavedChangesDialog';
import {
  showStaffInstallPrompt,
  staffInstallInstructions,
  useStaffAppInstalled
} from './staff-install';
import './field/field.css';

type Entry = WorkspaceEntry;
const installEntry = { id: '__install__', label: '安装到桌面', icon: 'download' };
export function StaffWorkspace({
  children,
  name,
  entries,
  active,
  onSelect,
  onPrepare,
  opening,
  onLogout,
  loading = false
}: {
  children: ReactNode;
  name: string;
  entries: Entry[];
  active: string;
  onSelect: (id: string) => void;
  onPrepare?: (id: string) => void;
  opening?: string;
  onLogout: () => void;
  loading?: boolean;
}) {
  const [more, setMore] = useState<'mobile' | 'desktop' | null>(null);
  const [installHelp, setInstallHelp] = useState(false);
  const appInstalled = useStaffAppInstalled();
  const sidebar = useRef<HTMLElement>(null);
  const activeGroup = entries.find((entry) => entry.id === active)?.group || '其他';
  const [expanded, setExpanded] = useState<string[] | null>(null);
  const expandedGroups = expanded ?? [activeGroup];
  // Resolving the initial workbench scene must not close a group being browsed.
  const activePage = active.startsWith('scene:') ? 'workbench' : active;
  useEffect(() => {
    setExpanded(null);
  }, [activePage]);
  useEffect(() => {
    const find = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== 'k' ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        document.querySelector('dialog[open]')
      )
        return;
      event.preventDefault();
      setMore('desktop');
    };
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, []);
  useEffect(() => {
    const nav = sidebar.current?.querySelector('nav');
    const entry = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !entry || entry.closest('[hidden]')) return;
    const bounds = nav.getBoundingClientRect(),
      item = entry.getBoundingClientRect();
    if (item.top < bounds.top) nav.scrollTop -= bounds.top - item.top + 8;
    else if (item.bottom > bounds.bottom) nav.scrollTop += item.bottom - bounds.bottom + 8;
  }, [active, expanded]);
  const [pending, setPending] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false),
    [navigationError, setNavigationError] = useState('');
  const [manualSaveMessage, setManualSaveMessage] = useState('');
  const [navigationSaveLabel, setNavigationSaveLabel] = useState('');
  const navigationLock = useRef(false);
  const updates = usePageRefresh();
  function choose(id: string) {
    if (navigationLock.current || pending) return;
    setMore(null);
    if (id === active) {
      void updates.refresh();
      return;
    }
    const editors = pendingEditors({ includeHidden: id === '__logout__' || id === '__refresh__' });
    if (editors.length) {
      const manualEditor = editors.find((editor) => !editor.canSave);
      const labels = new Set(editors.map((editor) => editor.saveLabel));
      setNavigationSaveLabel(
        labels.has('发布并继续') && labels.size > 1 ? '保存并发布后继续' : editors[0].saveLabel
      );
      setManualSaveMessage(
        manualEditor ? manualEditor.leaveMessage || '请返回页面完成操作，或丢弃修改后继续。' : ''
      );
      setNavigationError('');
      setPending(id);
      return;
    }
    finishNavigation(id);
  }
  function finishNavigation(id: string) {
    if (id.startsWith('scene:')) setExpanded(null);
    if (id === '__logout__') onLogout();
    else if (id === '__refresh__') window.location.reload();
    else onSelect(id);
  }
  useEffect(() => {
    const navigate = (event: Event) => choose((event as CustomEvent<string>).detail);
    window.addEventListener('staff-request-navigation', navigate);
    return () => window.removeEventListener('staff-request-navigation', navigate);
  });
  async function resolveNavigation(action: 'save' | 'discard') {
    if (navigationLock.current || !pending) return;
    navigationLock.current = true;
    setResolving(true);
    setNavigationError('');
    try {
      const editors = pendingEditors({
        includeHidden: pending === '__logout__' || pending === '__refresh__'
      });
      const manualEditor = editors.find((editor) => !editor.canSave);
      if (action === 'save' && manualEditor)
        throw new Error(manualEditor.leaveMessage || '请返回页面完成操作，或丢弃修改后继续。');
      for (const editor of editors) {
        if (action === 'save') {
          if ((await editor.save()) !== true)
            throw new Error(
              pending === '__refresh__'
                ? '修改尚未保存成功，请取消刷新后检查页面提示，或重试保存。'
                : '修改尚未保存成功，请取消切换后检查页面提示，或重试保存。'
            );
        } else editor.discard();
        // Let saved revisions and dirty flags reach nested editors before the
        // next operation (e.g. member profile followed by role bindings).
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      // Each editor explicitly acknowledges success. React may not have
      // committed its clean state or unmounted its guard in this task yet.
      const id = pending;
      setPending(null);
      finishNavigation(id);
    } catch (errorValue) {
      const error = failureFrom(errorValue);
      setNavigationError(error instanceof Error ? error.message : '操作失败，请重试。');
    } finally {
      navigationLock.current = false;
      setResolving(false);
    }
  }
  const groups = groupWorkspaceEntries(entries);
  const launcherGroups =
    more === 'mobile' && !appInstalled
      ? groups.map((group) =>
          group.label === '我的' ? { ...group, items: [...group.items, installEntry] } : group
        )
      : groups;
  async function chooseLauncherEntry(id: string) {
    if (id !== installEntry.id) {
      choose(id);
    } else if (!(await showStaffInstallPrompt())) {
      setMore(null);
      setInstallHelp(true);
    }
  }
  const primary: Entry[] = mobileWorkspaceEntries(entries);
  const overflow = entries.filter((entry) => !primary.some((item) => item.id === entry.id));
  const projectLink = (
    <a
      data-track="staff.staffworkspace.a.1"
      className="workspace-project-link"
      href="https://github.com/NEUP-Net-Depart/Pioneer-appointment-system"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="star&issue · 在 GitHub 支持项目或反馈问题（新标签页）"
    >
      <Github className="workspace-icon" aria-hidden="true" />
      star&amp;issue
    </a>
  );
  return (
    <div className={`field-app${loading ? ' workspace-bootstrap' : ''}`} aria-busy={loading}>
      <aside className="field-sidebar" ref={sidebar}>
        <a data-track="staff.staffworkspace.a.2" className="field-brand" href="/staff/">
          <img src="/assets/organization-logo.jpg" alt="" />
          <span>
            先锋<span>工作人员平台</span>
          </span>
        </a>
        <button
          data-track="staff.staffworkspace.button.3"
          className="workspace-find"
          type="button"
          aria-keyshortcuts="Control+k Meta+k"
          onClick={() => setMore('desktop')}
        >
          <WorkspaceIcon name="search" />
          查找功能
        </button>
        <nav aria-label="岗位工作导航">
          {groups.map((group) => (
            <section className="workspace-nav-group" key={group.label}>
              <h2>
                <button
                  data-track="staff.staffworkspace.button.4"
                  className="workspace-group-toggle"
                  type="button"
                  aria-expanded={expandedGroups.includes(group.label)}
                  onClick={() => {
                    if (expandedGroups.includes(group.label)) {
                      setExpanded([]);
                    } else if (group.items.length === 1 && group.items[0].id !== active) {
                      choose(group.items[0].id);
                    } else {
                      setExpanded([group.label]);
                    }
                  }}
                >
                  {group.label}
                  <span data-motion-value="text" aria-hidden="true">
                    {expandedGroups.includes(group.label) ? '−' : '+'}
                  </span>
                </button>
              </h2>
              <div className="workspace-nav-items" hidden={!expandedGroups.includes(group.label)}>
                {group.items.map((entry) => (
                  <button
                    data-track="staff.staffworkspace.button.5"
                    key={entry.id}
                    type="button"
                    className={active === entry.id ? 'active' : ''}
                    aria-label={entry.label}
                    aria-current={active === entry.id ? 'page' : undefined}
                    title={active === entry.id && updates.available ? '再次点击更新' : undefined}
                    onPointerEnter={() => onPrepare?.(entry.id)}
                    onFocus={() => onPrepare?.(entry.id)}
                    onTouchStart={() => onPrepare?.(entry.id)}
                    onClick={() => choose(entry.id)}
                  >
                    <WorkspaceIcon name={entry.icon} />
                    {entry.label}
                    {active === entry.id && updates.available && (
                      <span className="workspace-update-hint" aria-hidden="true">
                        更新
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </nav>
        <div className="field-sidebar-bottom">
          <span data-motion-value="text" className="field-avatar">
            {name.slice(-2)}
          </span>
          <div>
            <strong data-motion-value="text">{name}</strong>
            <button
              data-track="staff.staffworkspace.button.6"
              type="button"
              onClick={() => choose('__logout__')}
            >
              退出登录
            </button>
          </div>
        </div>
        {projectLink}
      </aside>
      <PullRefresh
        key={active}
        scope="main.workspace-route:not([hidden])"
        canRefresh={() => updates.available}
        onRefresh={updates.refresh}
      />
      <RefreshContext.Provider value={updates}>{children}</RefreshContext.Provider>
      {opening && (
        <div className="workspace-navigation-status" role="status">
          正在打开{opening}…
        </div>
      )}
      <nav className="field-bottom-nav" aria-label="手机岗位导航">
        {primary.map((entry) => (
          <button
            data-track="staff.staffworkspace.button.7"
            key={entry.id}
            type="button"
            className={active === entry.id ? 'active' : ''}
            aria-current={active === entry.id ? 'page' : undefined}
            onPointerEnter={() => onPrepare?.(entry.id)}
            onFocus={() => onPrepare?.(entry.id)}
            onTouchStart={() => onPrepare?.(entry.id)}
            onClick={() => choose(entry.id)}
          >
            <WorkspaceIcon name={entry.icon} />
            {entry.label === '工作台' ? '工作台' : entry.label.replace('工作台', '')}
          </button>
        ))}
        {overflow.length > 0 && (
          <button
            data-track="staff.staffworkspace.button.8"
            type="button"
            className={overflow.some((entry) => entry.id === active) ? 'active' : ''}
            onClick={() => setMore('mobile')}
          >
            <WorkspaceIcon name="more" />
            更多
          </button>
        )}
      </nav>
      {pending && (
        <UnsavedChangesDialog
          busy={resolving}
          error={navigationError}
          saveLabel={navigationSaveLabel || undefined}
          message={
            manualSaveMessage ||
            (navigationSaveLabel
              ? '继续前将发布当前排班调整。'
              : pending === '__logout__'
                ? '保存成功后退出登录，或丢弃本次未保存的改动。'
                : pending === '__refresh__'
                  ? '保存成功后刷新页面，或丢弃本次未保存的改动。'
                  : '请保存或丢弃修改后切换。')
          }
          onCancel={() => setPending(null)}
          onDiscard={() => void resolveNavigation('discard')}
          onSave={manualSaveMessage ? undefined : () => void resolveNavigation('save')}
        />
      )}
      {more && (
        <Modal title="工作入口" initialFocus="input[type=search]" onClose={() => setMore(null)}>
          <WorkspaceLauncher
            groups={launcherGroups}
            active={active}
            onSelect={chooseLauncherEntry}
            onPrepare={onPrepare}
          />
          <footer className="workspace-launcher-footer">{projectLink}</footer>
        </Modal>
      )}
      {installHelp && !appInstalled && (
        <Modal title="安装到桌面" compact onClose={() => setInstallHelp(false)}>
          <p>{staffInstallInstructions()}</p>
        </Modal>
      )}
    </div>
  );
}
