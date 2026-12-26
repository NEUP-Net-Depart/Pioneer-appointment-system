// Dependency-free contract loaded by both the sampler and the trusted publisher.
export const version = 1;
export const clock = '2026-11-05T02:00:00.000Z';
export const groups = ['sql', 'scaling', 'request', 'workload', 'migration'] as const;
export type Group = typeof groups[number];
export const standardGroups: Group[] = ['sql', 'scaling', 'request', 'workload'];
export const dailyQuota = { rowsRead: 5_000_000, rowsWritten: 100_000 };
export const browserClock = '2026-11-02T02:05:00.000Z';
export const windowMs = 600_000;

export const counters = ['rowsRead', 'rowsWritten', 'statements', 'calls', 'requests'] as const;
export const measurements = [...counters, 'sqlMs', 'd1Ms', 'wallMs', 'bytes'] as const;
export type Counter = typeof counters[number];
export type Metrics = Record<typeof measurements[number], number>;
export const thresholds: Record<Counter, [number, number]> = {
  rowsRead: [10, 50], rowsWritten: [5, 10], statements: [2, 5], calls: [2, 5], requests: [2, 10]
};

export const sizes = {
  S: { accounts: 100, memberships: 200, appointments: 2001, attendance: 1000, audits: 5000 },
  M: { accounts: 1000, memberships: 2000, appointments: 20001, attendance: 10000, audits: 50000 },
  L: { accounts: 2000, memberships: 10000, appointments: 100001, attendance: 50000, audits: 200000 },
  accounts: { accounts: 1000, memberships: 1100, appointments: 2001, attendance: 1000, audits: 5000 },
  memberships: { accounts: 100, memberships: 2000, appointments: 2001, attendance: 1000, audits: 5000 },
  history: { accounts: 100, memberships: 200, appointments: 20001, attendance: 10000, audits: 50000 },
  campus: { accounts: 100, memberships: 200, appointments: 20001, attendance: 1000, audits: 5000 }
};
export type Size = keyof typeof sizes;
export type Dataset = 'browser' | 'historical' | Size;

type Scenario = {
  group: Exclude<Group, 'scaling'>;
  role: string;
  budget: Partial<Record<Counter, number>>;
  axes?: Size[];
  linear?: true;
  units?: number;
  sessions?: number;
};
const fixed: Size[] = ['M', 'L'];
const sql = (role: string, budget: [number, number, number, number?], axes?: Size[]): Scenario => ({
  group: 'sql', role, axes,
  budget: { rowsRead: budget[0], rowsWritten: budget[1], statements: budget[2], calls: budget[3] ?? budget[2] }
});
const linear = (role: string, axes = fixed): Scenario => ({
  group: 'sql', role, axes, linear: true, budget: { rowsWritten: 0 }
});
const workload = (role: string, limits: [number, number, number, number, number], units = 1): Scenario => ({
  group: 'workload', role, units,
  budget: Object.fromEntries(counters.map((metric, index) => [metric, limits[index]]))
});
const browser = (role: string, requests: number, sessions?: number): Scenario => ({
  group: 'request', role, budget: { requests, ...(sessions ? { rowsWritten: 0 } : {}) }, sessions
});

export const scenarios: Record<string, Scenario> = {
  'account.find': sql('member', [64, 0, 1], [...fixed, 'accounts', 'memberships']),
  'auth.member': sql('member', [128, 0, 12], [...fixed, 'memberships']),
  'auth.leader': sql('cross-campus leader', [128, 0, 12], fixed),
  'auth.admin': sql('administrator', [128, 0, 16], fixed),
  'auth.login': sql('member', [160, 12, 24, 20], fixed),
  availability: sql('student', [160, 0, 8], [...fixed, 'history', 'campus']),
  'booking.next-date': sql('student', [105, 0, 12, 9], fixed),
  logout: sql('member', [64, 8, 3], fixed),
  'appointments.page-search': sql('administrator', [1550, 5, 36, 24], fixed),
  'appointments.overview': linear('administrator'),
  'appointments.statistics': linear('administrator'),
  'field.board': sql('administrator', [3800, 0, 20, 15], fixed),
  'field.detail': sql('repair technician', [1350, 5, 16, 11], [...fixed, 'history']),
  'staff.workbench': sql('repair technician', [1450, 0, 26, 18], fixed),
  'members.list': linear('administrator', [...fixed, 'accounts', 'memberships']),
  'members.detail-permissions': sql('administrator', [400, 0, 48], fixed),
  'accounts.list': linear('administrator'),
  'attendance.history': linear('administrator', [...fixed, 'history']),
  'attendance.volunteer-export': linear('administrator'),
  'roster.week': linear('administrator'),
  'workload.booking': workload('student', [3200, 48, 76, 65, 7]),
  'workload.duty': workload('member and administrator', [3800, 72, 160, 100, 9]),
  'workload.repair': workload('reception, technician and administrator', [60_000, 112, 250, 168, 11]),
  'workload.attendance-50': workload('administrator', [350_000, 960, 3200, 2040, 102], 50),
  'workload.members': workload('administrator', [7000, 48, 94, 44, 6], 2),
  'workload.roster-cover': workload('administrator and two members', [78_000, 56, 196, 112, 8]),
  'workload.cleanup': workload('scheduled tasks', [32, 12, 8, 8, 0]),
  'request.login': browser('administrator', 8),
  'request.restore': browser('administrator', 7),
  'request.active-10m': browser('administrator', 66, 1),
  'request.hidden-10m': browser('administrator', 1, 1),
  'request.tabs-10m': browser('administrator', 70, 1),
  'request.staff-navigation': browser('administrator', 45),
  'request.attendance-refresh': browser('administrator', 12),
  'request.retry': browser('administrator', 4),
  'request.student-calendar': browser('student', 5),
  'migration.historical': { group: 'migration', role: 'migration', budget: {} }
};

export function matrix(selected: Group[], stress: boolean) {
  const cases: { id: string; size: Dataset; group: Group; repetitions: number }[] = [];
  for (const [id, scenario] of Object.entries(scenarios)) {
    if (scenario.group === 'sql') {
      if (selected.includes('sql') || (selected.includes('scaling') && scenario.axes))
        cases.push({ id, size: 'S', group: 'sql', repetitions: 3 });
      if (selected.includes('scaling')) for (const size of scenario.axes ?? [])
        if (size !== 'L' || stress) cases.push({ id, size, group: 'scaling', repetitions: 3 });
    } else if (selected.includes(scenario.group)) {
      const size = scenario.group === 'request' ? 'browser' : scenario.group === 'migration' ? 'historical' : 'S';
      cases.push({ id, size, group: scenario.group, repetitions: scenario.group === 'request' ? 2 : 3 });
    }
  }
  return cases;
}

export type Query = { sql: string; rowsRead: number; rowsWritten: number; statements: number; plan: string[] };
export type ApiCount = { requests: number; repeats: number; retries: number; polls: number; errors: number; injected: number; rowsRead: number; rowsWritten: number; statements: number; calls: number };
export type Sample = Metrics & { api?: Record<string, ApiCount> };
export type Result = { id: string; size: Dataset; runs: Sample[]; queries: Query[]; issue?: 'operation' | 'metadata' | 'fixture' | 'timeout' };
export type Side = {
  versions: Record<string, string>;
  datasets: Partial<Record<Dataset, { counts: typeof sizes.S; hash: string; storageBytes?: number }>>;
  results: Result[];
  controls: { size: Size; scan: number; write: number }[];
  issue?: 'setup' | 'timeout' | 'missing' | 'controls';
};

export const identity = /^[a-f0-9]{40}$/;
export const scenarioId = /^[a-z][a-z0-9.-]{0,63}$/;
export const maxReportBytes = 2 * 1024 * 1024;
export type Revision = { base: string; head: string; merge: string };
export type Run = Revision & { repository: string; pr: number; id: number; attempt: number; trusted: string };
export type Report = {
  version: number;
  spec: string;
  run: Run;
  groups: Group[];
  stress: boolean;
  bootstrap: boolean;
  proposed: string[];
  base?: Side;
  candidate?: Side;
};

export function selection(files: string[], requestedStress: boolean, manual: boolean): { groups: Group[]; stress: boolean } {
  // GitHub's compare endpoint caps the file list at 300. Use the same
  // conservative scope on either side of that reporting limit.
  const relevant = files.filter((path) => !/\.(?:md|png|jpe?g|gif|webp|ico|css)$/i.test(path));
  const stress = requestedStress || files.length >= 300 || relevant.some((path) => /^(?:database|migrations)\//.test(path));
  if (stress) return { groups: [...standardGroups, 'migration'], stress };
  if (!manual && relevant.length === 0) return { groups: [], stress };
  if (!manual && relevant.every((path) => /^(?:frontend|public)\//.test(path))) return { groups: ['request', 'workload'], stress };
  return { groups: standardGroups, stress };
}
