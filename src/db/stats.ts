import { dashboardDuty, type DutyDay } from './dashboard-duty.ts';
import type { D1Result } from '@cloudflare/workers-types';
import type { StaffRole } from '../../shared/staff-types.ts';

interface DailyCount {
  date: string;
  total: number;
  completed: number;
  expired: number;
  cancelled: number;
}
interface LabelCount {
  label: string | null;
  total: number;
}
interface FaultCount extends LabelCount {
  unresolved: number;
  partial: number;
}
interface TechnicianCount {
  account: string;
  assigned_to_name: string | null;
  student_id: string | null;
  role: StaffRole | null;
  identity_memberships: string;
  special_identities: string | null;
  started: number;
  completed: number;
}
import type { Database } from '../platform/environment.ts';
import { dateKey } from '../../shared/time.ts';
import { specialIdentitiesSql } from './staff-access.ts';

const finished = "status='completed'";
const classified =
  "status='completed' AND outcome IN ('repaired','partially_repaired','unrepaired','not_needed')";
const measures = {
  total: `COUNT(*)`,
  linkedRepairs: `COUNT(CASE WHEN parent_appointment_id IS NOT NULL AND status NOT IN ('cancelled','expired') AND (received_at IS NOT NULL OR started_at IS NOT NULL) THEN 1 END)`,
  completed: `COUNT(CASE WHEN ${finished} THEN 1 END)`,
  cancelled: `COUNT(CASE WHEN status='cancelled' THEN 1 END)`,
  expired: `COUNT(CASE WHEN status='expired' THEN 1 END)`,
  classified: `COUNT(CASE WHEN ${classified} THEN 1 END)`,
  repaired: `COUNT(CASE WHEN ${finished} AND outcome='repaired' THEN 1 END)`,
  partial: `COUNT(CASE WHEN ${finished} AND outcome='partially_repaired' THEN 1 END)`,
  unresolved: `COUNT(CASE WHEN ${finished} AND outcome='unrepaired' THEN 1 END)`,
  onsite: `COUNT(CASE WHEN source='onsite' THEN 1 END)`,
  repairing: `COUNT(CASE WHEN status='in_progress' THEN 1 END)`,
  received: `COUNT(CASE WHEN status='booked' AND received_at IS NOT NULL THEN 1 END)`,
  repairMinutes: `SUM(CASE WHEN status='completed' AND julianday(completed_at)>=julianday(started_at) THEN (julianday(completed_at)-julianday(started_at))*1440 ELSE 0 END)`,
  repairSamples: `COUNT(CASE WHEN status='completed' AND julianday(completed_at)>=julianday(started_at) THEN 1 END)`,
  waitMinutes: `SUM(CASE WHEN julianday(started_at)>=julianday(received_at) THEN (julianday(started_at)-julianday(received_at))*1440 ELSE 0 END)`,
  waitSamples: `COUNT(CASE WHEN julianday(started_at)>=julianday(received_at) THEN 1 END)`,
  longWait: `COUNT(CASE WHEN julianday(started_at)>julianday(received_at,'+30 minutes') THEN 1 END)`,
  longRepair: `COUNT(CASE WHEN status='completed' AND julianday(completed_at)>julianday(started_at,'+60 minutes') THEN 1 END)`,
  overnight: `COUNT(CASE WHEN status IN ('booked','in_progress') AND COALESCE(received_at,started_at) IS NOT NULL AND date(COALESCE(received_at,started_at),'+8 hours')<? THEN 1 END)`
};
type Summary = Record<keyof typeof measures, number>;
const fields = Object.keys(measures) as (keyof Summary)[];
const emptySummary = () => Object.fromEntries(fields.map((key) => [key, 0])) as Summary;
function indicators(counts: Summary) {
  return {
    total: counts.total,
    completed: counts.completed,
    expired: counts.expired,
    open: counts.received + counts.repairing,
    averageWait: counts.waitSamples ? Math.round(counts.waitMinutes / counts.waitSamples) : null,
    averageRepair: counts.repairSamples
      ? Math.round(counts.repairMinutes / counts.repairSamples)
      : null,
    success: counts.classified ? Math.round((counts.repaired * 100) / counts.classified) : null
  };
}

export function statsRepository(db: Database) {
  return {
    async aggregate({
      start,
      end,
      day,
      campuses: authorizedCampuses,
      identityDate = dateKey(),
      dutyCampuses = [],
      instant = new Date().toISOString()
    }: {
      dutyCampuses?: string[];
      instant?: string;
      start?: string;
      end?: string;
      day?: string;
      campuses: readonly string[];
      identityDate?: string;
    }) {
      const campusScope = authorizedCampuses.length
        ? `campus IN (${authorizedCampuses.map(() => '?').join(',')})`
        : '0';
      const where = campusScope + (day ? ' AND date=?' : start ? ' AND date>=? AND date<=?' : '');
      const args = [...authorizedCampuses, ...(day ? [day] : start ? [start, end] : [])];
      const singleDay = !!day || (!!start && start === end);
      const slot = singleDay
        ? "CASE WHEN source='onsite' THEN '现场登记' ELSE time_slot END"
        : "''";
      const sql = [
        `SELECT campus AS label,date,${slot} AS period,json_array(${Object.values(measures).join(',')}) AS counts
          FROM appointments WHERE ${where} GROUP BY campus,date${singleDay ? ',period' : ''}`,
        `SELECT fault_type AS label,COUNT(*) AS total, COUNT(CASE WHEN outcome='unrepaired' THEN 1 END) AS unresolved, COUNT(CASE WHEN outcome='partially_repaired' THEN 1 END) AS partial FROM appointments WHERE ${where} AND ${finished} GROUP BY fault_type ORDER BY total DESC,fault_type`
      ];
      const workload = db
        .prepare(
          `SELECT w.*,trim(s.name) AS assigned_to_name,m.student_id,s.role,
          (SELECT json_group_array(json_object('assignmentType',assignment_type,'isPrimary',is_primary,'positionCode',position_code,'departmentName',department_name))
           FROM (SELECT mm.assignment_type,mm.is_primary,mm.position_code,d.name AS department_name
             FROM member_department_memberships mm JOIN departments d ON d.id=mm.department_id
             WHERE mm.member_id=s.member_id AND d.enabled=1
               AND mm.effective_from<=? AND (mm.effective_to IS NULL OR mm.effective_to>?)
             ORDER BY mm.is_primary DESC,mm.assignment_type,mm.id)) AS identity_memberships,
          ${specialIdentitiesSql('s.member_id')} AS special_identities
        FROM (
          SELECT assigned_to AS account,COUNT(*) AS started,COUNT(CASE WHEN ${finished} THEN 1 END) AS completed
          FROM appointments WHERE ${where} AND assigned_to IS NOT NULL AND status IN ('in_progress','completed')
          GROUP BY assigned_to
        ) w LEFT JOIN staff_accounts s ON s.account=w.account AND EXISTS(SELECT 1 FROM members m WHERE m.id=s.member_id AND m.status='active')
        LEFT JOIN members m ON m.id=s.member_id
        ORDER BY w.completed DESC,w.account`
        )
        .bind(identityDate, identityDate, ...args);
      const [days, faults, technicians, duties] = await db.batch([
        db.prepare(sql[0]).bind(identityDate, ...args),
        db.prepare(sql[1]).bind(...args),
        workload,
        ...(dutyCampuses.length
          ? [
              dashboardDuty(
                db,
                dutyCampuses,
                day || start || '2000-01-01',
                day || end || '2100-12-31',
                instant
              )
            ]
          : [])
      ]);
      const summary = emptySummary();
      const sites = new Map<string, Summary>();
      const backlog = new Map<string, { date: string; campus: string; count: number }>();
      const patterns = new Map<string, { counts: Summary; dates: Set<string> }>();
      const daily = new Map<string, DailyCount>();
      for (const row of (
        days as D1Result<{ date: string; label: string; period: string; counts: string }>
      ).results) {
        const site = sites.get(row.label) ?? emptySummary();
        const bucket = daily.get(row.date) ?? {
          date: row.date,
          total: 0,
          completed: 0,
          cancelled: 0,
          expired: 0
        };
        const key = singleDay
          ? row.period
          : String((new Date(row.date + 'T00:00:00Z').getUTCDay() + 6) % 7);
        const pattern = patterns.get(key) ?? { counts: emptySummary(), dates: new Set<string>() };
        pattern.dates.add(row.date);
        patterns.set(key, pattern);
        const values = JSON.parse(row.counts) as number[];
        fields.forEach((key, index) => {
          if (key === 'overnight' && values[index]) {
            const oldest = backlog.get(row.label);
            if (!oldest || row.date < oldest.date)
              backlog.set(row.label, { date: row.date, campus: row.label, count: values[index] });
            else if (oldest.date === row.date) oldest.count += values[index];
          }
          summary[key] += values[index];
          pattern.counts[key] += values[index];
          site[key] += values[index];
          if (key === 'total' || key === 'completed' || key === 'cancelled' || key === 'expired')
            bucket[key] += values[index];
        });
        sites.set(row.label, site);
        daily.set(row.date, bucket);
      }
      return {
        summary,
        firstBacklog: [...backlog.values()].sort(
          (a, b) => a.date.localeCompare(b.date) || b.count - a.count
        )[0],
        demand: [...patterns]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([period, { counts, dates }]) => ({
            label: singleDay ? period : '周' + '一二三四五六日'[Number(period)],
            days: dates.size,
            ...indicators(counts)
          })),
        daily: [...daily.values()]
          .sort((left, right) => left.date.localeCompare(right.date))
          .map(({ date, total, completed, cancelled, expired }) => ({
            date,
            total,
            completed,
            ...(cancelled ? { cancelled } : {}),
            ...(expired ? { expired } : {})
          })),
        duty: duties ? (duties as D1Result<DutyDay>).results : undefined,
        faults: (faults as D1Result<FaultCount>).results,
        campuses: [...sites]
          .map(([label, site]) => ({
            label,
            ...indicators(site)
          }))
          .sort((left, right) => right.total - left.total),
        technicians: (technicians as D1Result<TechnicianCount>).results
      };
    }
  };
}
