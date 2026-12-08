import type { Query } from '@tanstack/react-query';
import type { StaffProfileDto } from '../../shared/staff-types.ts';
import type { MemberActivationDto, MemberDetailDto } from './management-types.ts';
import { failureFrom } from '../../shared/api-types.ts';

interface MemberAccountProps {
  user: StaffProfileDto;
  detail: MemberDetailDto;
  onSaved(): unknown;
  onDirty(dirty: boolean): void;
  onBusy(busy: boolean): void;
}
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useContext, useState } from 'react';
import { request } from './request.ts';
import { ActivityContext, Notice } from './field/ui';
import { AccountEditor } from './Accounts.tsx';

const permissionLabels: Record<string, string> = {
  'repair.summary.read': '查看预约与工单',
  'repair.receive': '接收设备',
  'repair.start': '开始维修',
  'repair.finish.own': '完结本人维修',
  'repair.transfer': '转派工单',
  'repair.correct': '修正维修记录',
  'customer.identity.read': '查看机主身份',
  'customer.contact.read': '查看机主联系方式',
  'onsite.create': '现场登记',
  'onsite.frontdesk.create': '前台登记',
  'attendance.self': '签到',
  'attendance.token.issue': '展示签到码',
  'attendance.session.manage': '管理签到场次',
  'attendance.correct': '补录与修正考勤',
  'attendance.export': '导出考勤',
  'roster.read': '查看排班',
  'roster.manage': '管理排班',
  'roster.repair.manage': '管理维修排班',
  'roster.office.manage': '管理办公排班',
  'members.manage': '管理人员',
  'accounts.manage': '管理账号',
  'roles.manage': '管理系统授权',
  'statistics.read': '查看和导出统计',
  'booking.manage': '配置预约',
  'settings.manage': '修改系统设置',
  'audit.read': '查看审计记录',
  'data.delete': '清理数据'
};

const activationStatus = {
  unset: '待开通',
  open: '待申请',
  revoked: '已撤销',
  activated: '已激活'
};

function MemberActivation({
  memberId,
  value,
  onSaved,
  onBusy
}: Pick<MemberAccountProps, 'onSaved' | 'onBusy'> & {
  memberId: string;
  value: MemberActivationDto;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function change() {
    setBusy(true);
    setError('');
    onBusy(true);
    try {
      if (value.status === 'unset') {
        await request(`/api/members/${encodeURIComponent(memberId)}/activation`, {
          method: 'POST',
          body: { stateToken: value.stateToken }
        });
      } else {
        await request(`/api/staff-whitelist/${encodeURIComponent(value.studentId)}`, {
          method: 'PATCH',
          body: { status: value.status === 'open' ? 'revoked' : 'open' }
        });
      }
      await onSaved();
    } catch (failure) {
      setError(failureFrom(failure).message);
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <section aria-label="账号激活状态" aria-busy={busy}>
      <Notice>{error}</Notice>
      <p>尚未创建登录账号</p>
      <p data-motion-value="text">激活状态：{activationStatus[value.status]}</p>
      <fieldset className="workspace-campus-options workspace-campus-readonly" disabled>
        <legend>授权校区</legend>
        {['南湖', '浑南'].map((campus) => (
          <label className="workspace-check" key={campus}>
            <input
              data-track="staff.memberaccount.campus"
              type="checkbox"
              checked={value.authorizedCampuses.includes(campus)}
              disabled
            />
            <span>{campus}</span>
          </label>
        ))}
      </fieldset>
      <p>额外系统授权：{value.roleNames.join('、') || '无'}</p>
      {!value.canConfigure && <p role="alert">开放申请前，请确认档案已启用且有授权校区。</p>}
      {(value.canConfigure || value.status === 'open') && (
        <button
          data-track="staff.memberaccount.button.1"
          disabled={busy}
          onClick={() => void change()}
        >
          {value.status === 'unset'
            ? '开通激活'
            : value.status === 'revoked'
              ? '恢复资格'
              : '撤销资格'}
        </button>
      )}
    </section>
  );
}

export function MemberAccount({ user, detail, onSaved, onDirty, onBusy }: MemberAccountProps) {
  const account = detail.account;
  const protectedAccount = account?.protected || detail.member.memberId === user.memberId;
  const client = useQueryClient();
  const queryKey = [`/api/members/${encodeURIComponent(detail.member.memberId)}/activation`];
  const result = useQuery<MemberActivationDto>({
    queryKey,
    enabled: useContext(ActivityContext) && !account,
    refetchInterval: false
  });
  const saved = async () => {
    await client.invalidateQueries({ queryKey });
    const affectedQueries = {
      predicate: (query: Query) =>
        ['/api/users', '/api/staff-whitelist', '/api/activation-requests'].includes(
          query.queryKey[0] as string
        )
    };
    await client.cancelQueries(affectedQueries);
    await client.invalidateQueries(affectedQueries);
    await onSaved();
  };

  if (account) {
    return (
      <div className="member-account">
        <section className="member-account-security" aria-labelledby="member-account-security">
          <div>
            <h3 id="member-account-security">登录账号</h3>
            <p>{account.account}</p>
          </div>
          {detail.actions?.resetPassword ? (
            <AccountEditor
              embedded
              item={account}
              onSaved={onSaved}
              onDirty={onDirty}
              onBusy={onBusy}
            />
          ) : protectedAccount ? (
            <p className="field-muted">密码由账号本人在「账号安全」中修改。</p>
          ) : null}
        </section>
        <section className="member-account-permissions" aria-label="当前可操作权限">
          <div>
            <h3>当前可操作权限</h3>
            {account.authorizedCampuses.length > 0 && (
              <p className="field-muted">授权校区 · {account.authorizedCampuses.join('、')}</p>
            )}
          </div>
          {account.permissionCodes.length ? (
            <ul>
              {account.permissionCodes.map((code) => (
                <li key={code}>{permissionLabels[code] || code}</li>
              ))}
            </ul>
          ) : (
            <p className="field-muted">暂无可用权限</p>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="member-account" aria-busy={result.isPending}>
      <Notice>{result.error?.message}</Notice>
      {result.data && (
        <MemberActivation
          key={result.data.stateToken}
          memberId={detail.member.memberId}
          value={result.data}
          onSaved={saved}
          onBusy={onBusy}
        />
      )}
    </div>
  );
}
