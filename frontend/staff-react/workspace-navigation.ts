export interface WorkspaceEntry {
  id: string;
  label: string;
  group?: string;
  icon?: string;
  keywords?: string;
}

// Presentation only. Entries are supplied after the existing permission checks.
export const workspaceGroups = ['现场工作', '排班考勤', '人员权限', '业务设置', '我的'];

const destinations: Partial<
  Record<string, readonly [group: string, icon: string, keywords: string]>
> = {
  'scene:today': ['现场工作', 'desk', '接待 接收 扫码 登记 接单 维修 保修 签到'],
  staff: ['现场工作', 'records', '预约 查询 返修 工单'],
  stats: ['现场工作', 'chart', '统计 工作量'],
  'duty-today': ['排班考勤', 'calendar', '今日值班 签到 考勤 补录'],
  'duty-plan': ['排班考勤', 'dutyPlan', '安排下周 排班 空闲'],
  'duty-mine': ['排班考勤', 'dutyMine', '我的值班 调班 接替 志愿 时长'],
  'duty-history': ['排班考勤', 'chart', '统计与历史 报表 导出'],
  members: ['人员权限', 'people', '人员 成员 部门 导入 激活 账号 审核'],
  permissions: ['人员权限', 'shield', '角色 权限 授权'],
  'capacity-template': ['业务设置', 'template', '每周模板 预约 名额'],
  'capacity-actual': ['业务设置', 'capacity', '日期实际容量 每日 名额'],
  'capacity-locations': ['业务设置', 'location', '维修地点 地址'],
  'capacity-serviceDays': ['业务设置', 'pausedCalendar', '暂停日期 停止服务'],
  'capacity-rules': ['业务设置', 'clock', '放号时间 预约规则'],
  'capacity-notices': ['业务设置', 'notice', '校区公告 通知'],
  'scene:mine': ['我的', 'person', '个人 资料'],
  settings: ['我的', 'shield', '账号 安全 密码 退出']
};

export function workspaceEntry<T extends WorkspaceEntry>(entry: T) {
  const [group, icon, keywords] = destinations[entry.id] || ['我的', 'records', ''];
  return { ...entry, group, icon, keywords };
}

export function groupWorkspaceEntries<T extends WorkspaceEntry>(entries: readonly T[]) {
  return workspaceGroups
    .map((label) => ({
      label,
      items: entries
        .filter((entry) => entry.group === label)
        .sort(
          (a, b) =>
            Object.keys(destinations).indexOf(a.id) - Object.keys(destinations).indexOf(b.id)
        )
    }))
    .filter((group) => group.items.length);
}

export function mobileWorkspaceEntries<T extends WorkspaceEntry>(entries: readonly T[]) {
  const duty = entries.find((entry) => entry.id === 'duty-today' || entry.id === 'duty-mine');
  const today = entries.find((entry) => entry.id === 'scene:today');
  const work = [duty, today].filter((entry): entry is T => entry !== undefined);
  const records = entries.find((entry) => entry.id === 'staff');
  return [...work, ...(records ? [records] : [])];
}

export function matchesWorkspaceEntry(
  entry: Pick<WorkspaceEntry, 'label' | 'keywords'>,
  group: string,
  query: string
) {
  const search = query.trim().toLocaleLowerCase();
  if (group.toLocaleLowerCase() === search) return true;
  const text = `${entry.label} ${entry.keywords || ''}`.toLocaleLowerCase();
  return search.split(/\s+/).every((word: string) => text.includes(word));
}
