import type { StaffProfileDto } from '../../shared/staff-types.ts';
import { useContext, useState } from 'react';
import { ActivityContext } from './field/ui';
import { WorkspaceHeader } from './WorkspaceHeader';
import { WorkspaceSections } from './WorkspaceSections';
import { useWorkspaceValue } from './workspace-session';
import { staffPermission } from '../../shared/staff-access.ts';
import { Members } from './Members.tsx';
import { Accounts, ActivationReview } from './Accounts.tsx';

export function People({ user }: { user: StaffProfileDto }) {
  const active = useContext(ActivityContext);
  const canManageMembers = staffPermission(user, 'members.manage');
  const canManageAccounts = staffPermission(user, 'accounts.manage');
  const sections = [
    ...(canManageMembers ? [{ id: 'members', label: '人员列表' }] : []),
    ...(canManageAccounts
      ? canManageMembers
        ? [{ id: 'review', label: '激活审核' }]
        : [{ id: 'accounts', label: '激活与账号' }]
      : [])
  ];
  const [selected, setSelected] = useWorkspaceValue('people', sections[0]?.id || '', (value) =>
      sections.some((section) => section.id === value)
    ),
    [visited, setVisited] = useState([selected]);
  const [reviewTarget, setReviewTarget] = useState('');
  const section = sections.some((item) => item.id === selected) ? selected : sections[0]?.id;
  function openSection(id: string) {
    setSelected(id);
    setVisited((current) => [...new Set([...current, id])]);
  }
  return (
    <section className="react-page people-workspace">
      <WorkspaceHeader group="人员权限" title="人员管理" />
      <WorkspaceSections
        refreshable
        label="人员管理功能"
        items={sections}
        value={section}
        onChange={(id) => {
          if (id !== section) setReviewTarget('');
          openSection(id);
        }}
      />
      {sections
        .filter((item) => visited.includes(item.id) || item.id === section)
        .map((item) => (
          <ActivityContext.Provider key={item.id} value={active && section === item.id}>
            <div hidden={section !== item.id}>
              {item.id === 'members' ? (
                <Members
                  user={user}
                  onReview={
                    canManageAccounts
                      ? (studentId) => {
                          setReviewTarget(studentId);
                          openSection('review');
                        }
                      : undefined
                  }
                />
              ) : item.id === 'review' ? (
                <ActivationReview
                  key={reviewTarget}
                  user={user}
                  includeInvitations
                  initialSearch={reviewTarget}
                />
              ) : (
                <Accounts user={user} />
              )}
            </div>
          </ActivityContext.Provider>
        ))}
    </section>
  );
}
