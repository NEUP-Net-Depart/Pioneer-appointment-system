import type { Database } from '../platform/environment.ts';
import { addDays } from '../../shared/time.ts';

export interface DutyDay {
  date: string;
  campusId: string;
  signed: number;
  present: number;
  absent: number;
  support: number;
  upcoming: number;
}

export function dashboardDuty(
  db: Database,
  campusIds: string[],
  first: string,
  last: string,
  instant: string
) {
  const sites = JSON.stringify(campusIds);
  return db
    .prepare(
      `WITH activity AS (
    SELECT a.business_date AS day,a.campus_id AS campus,a.member_id AS member,a.end_at AS finish,0 AS signed
    FROM roster_weeks w JOIN duty_assignments a ON a.week_id=w.id AND a.active=1
    WHERE w.week_start BETWEEN ? AND ? AND a.business_date BETWEEN ? AND ?
      AND a.campus_id IN (SELECT value FROM json_each(?))
    UNION ALL
    SELECT e.business_date,e.campus_id,r.member_id,NULL,1
    FROM attendance_events e JOIN attendance_records r ON r.event_id=e.id
    WHERE e.type='duty' AND e.business_date BETWEEN ? AND ? AND e.campus_id IN (SELECT value FROM json_each(?))
  ), people AS (
    SELECT day,campus,member,MAX(signed) AS checked,MAX(finish) AS last_shift
    FROM activity GROUP BY campus,day,member
  ), duties AS (
    SELECT *,julianday(day||'T'||last_shift||':00+08:00')<=julianday(?) AS ended FROM people
  )
  SELECT day AS date,campus AS campusId,SUM(checked) AS signed,
    COUNT(CASE WHEN ended AND checked THEN 1 END) AS present,
    COUNT(CASE WHEN ended AND NOT checked THEN 1 END) AS absent,
    COUNT(CASE WHEN last_shift IS NULL AND checked THEN 1 END) AS support,
    COUNT(CASE WHEN NOT ended AND NOT checked THEN 1 END) AS upcoming
  FROM duties WHERE NOT EXISTS (SELECT 1 FROM service_day_overrides s
    WHERE s.business_date=day AND s.campus_id=campus AND s.paused=1)
  GROUP BY campus,day ORDER BY day DESC,campus`
    )
    .bind(addDays(first, -6), last, first, last, sites, first, last, sites, instant);
}
