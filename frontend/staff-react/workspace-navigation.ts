export interface WorkspaceEntry {
  id: string;
  label: string;
  group?: string;
  icon?: string;
  keywords?: string;
}

// Presentation only. Entries are supplied after the existing permission checks.
export const surveyWorkspaceGroup = '回访调查';
export const workspaceGroups = [
  '现场工作',
  '排班考勤',
  '人员权限',
  surveyWorkspaceGroup,
  '业务设置',
  '我的'
];

export const surveyWorkspaceEntries = {
  settings: { id: 'surveys', label: '问卷设置' },
  records: { id: 'survey-records', label: '调查记录' },
  responses: { id: 'survey-responses', label: '回收统计' }
} as const;
export type SurveyWorkspaceSection = keyof typeof surveyWorkspaceEntries;

export function surveySectionForEntry(id: string): SurveyWorkspaceSection | undefined {
  return (Object.keys(surveyWorkspaceEntries) as SurveyWorkspaceSection[]).find(
    (section) => surveyWorkspaceEntries[section].id === id
  );
}

const destinations: Partial<
  Record<string, readonly [group: string, icon: string, keywords: string]>
> = {
  'scene:today': ['现场工作', 'desk', '接待 接收 扫码 登记 接单 维修 保修 签到'],
  staff: ['现场工作', 'records', '预约 查询 返修 工单'],
  stats: ['现场工作', 'chart', '统计 工作量'],
  [surveyWorkspaceEntries.settings.id]: [surveyWorkspaceGroup, 'settings', '问卷 发放 链接 有效期'],
  [surveyWorkspaceEntries.records.id]: [surveyWorkspaceGroup, 'records', '调查 工单 链接 CSV 导出'],
  [surveyWorkspaceEntries.responses.id]: [surveyWorkspaceGroup, 'chart', '回收 评分 回答 CSV'],
  duties: [
    '排班考勤',
    'calendar',
    '今日 值班 排班 空闲 签到 考勤 补录 接替 调岗 志愿 时长 报表 导出'
  ],
  members: ['人员权限', 'people', '人员 成员 部门 导入 激活 账号 审核'],
  permissions: ['人员权限', 'shield', '角色 权限 授权'],
  capacity: ['业务设置', 'settings', '预约 配置 名额 暂停 公告 地点 放号'],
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
  const ids = ['duties', 'scene:today'];
  const work = ids
    .map((id) => entries.find((entry) => entry.id === id))
    .filter((entry): entry is T => entry !== undefined)
    .slice(0, 2);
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
