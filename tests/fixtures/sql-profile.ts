import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import type { Database } from '../../src/platform/environment.ts';
import { hashPassword } from '../../src/lib/passwords.ts';
import { clock, sizes, type Size } from '../tools/performance-spec.ts';
import { migrationStatements } from './staff-cutover.ts';
import { STAFF_PASSWORD, workflowSeed } from './workflow-seed.ts';

export const day = clock.slice(0, 10);
export const member = '20260001', leader = '20260002', admin = 'root001';
export const technician = '20261003', receptionist = '20261001', alternate = '20261002';
export const target = 'target-booking';
export const historicalBoundary = '0053_signature_documents.sql';

export async function migrationFiles() {
  return (await readdir('migrations')).filter((name) => name.endsWith('.sql')).sort();
}

export async function applyMigrations(db: Database, names: string[]) {
  for (const name of names) {
    const sql = await readFile(`migrations/${name}`, 'utf8');
    await db.batch(migrationStatements(sql).map((statement) => db.prepare(statement)));
  }
}

const numbers = (count: number) =>
  `WITH RECURSIVE n(x) AS (SELECT 1 WHERE ${count}>0 UNION ALL SELECT x+1 FROM n WHERE x<${count})`;

// The base slice is identical on every axis. The larger datasets append data
// without changing the target account, its scope, or the target day's capacity.
export async function seedSqlProfile(db: Database, size: Size, historical = false) {
  const counts = sizes[size];
  const accounts = counts.accounts - 5; // workflow fixtures + protected administrator
  const extraMemberships = counts.memberships - counts.accounts - 3;
  const remote = size === 'history' ? 1000 : size === 'campus' ? counts.appointments - 1001 : (counts.appointments - 1) / 2;
  const history = counts.appointments - remote - 1;
  const attendanceDays = Math.ceil(counts.attendance / (counts.accounts - 2));
  const password = hashPassword(STAFF_PASSWORD);
  const appointmentColumns = `id,student_id,name,campus,social,device_type,brand,device_model,warranty,fault_type,date,time_slot,
    status,outcome,source,expires_at,access_token_hash,credential_rotated_at,created_at,agreement_at,agreement_version`;
  const statements = [
    ...migrationStatements(workflowSeed(day)),
    `INSERT INTO staff_accounts(account,name,role,home_campus,protected,password_hash,created_at)
     VALUES ('${admin}','Bench administrator','superadmin','南湖',1,'${password}','2000-01-01')`,
    `${numbers(accounts)} INSERT INTO staff_accounts(account,name,role,home_campus,password_hash,created_at)
      SELECT CAST(CASE WHEN x<=2 THEN 20260000+x ELSE 20265000+x END AS TEXT),'Bench member','technician',CASE WHEN x>2 AND x%2=0 THEN '浑南' ELSE '南湖' END,
      CASE WHEN x=1 THEN '${password}' ELSE 'unused' END,'2000-01-01' FROM n`,
    `INSERT INTO staff_campus_grants(account,campus) SELECT account,home_campus FROM staff_accounts WHERE account NOT LIKE '2026100%'`,
    `INSERT INTO staff_campus_grants(account,campus) VALUES ('${admin}','浑南')`,
    `INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at)
      SELECT 'post-'||account,member_id,CASE WHEN account='${leader}' THEN 'unit-device' ELSE 'dept-hardware' END,
      CASE WHEN account='${leader}' THEN 'director' ELSE 'member' END,'primary',1,'2000-01-01','2000-01-01'
      FROM staff_accounts WHERE account NOT LIKE '2026100%'`,
    `${numbers(extraMemberships)} INSERT INTO member_department_memberships
      (id,member_id,department_id,assignment_type,is_primary,effective_from,effective_to,created_at)
      SELECT 'former-'||x,'member-'||(20265003+(x-1)%${accounts - 2}),'dept-network','exchange',0,
      date('2001-01-01','+'||((x-1)/${accounts - 2})||' months'),
      date('2001-02-01','+'||((x-1)/${accounts - 2})||' months'),'2000-01-01' FROM n`,
    ...([[history, '南湖', "date('2020-01-01','+'||(x%1000)||' days')", 0], [remote, '浑南', `'${day}'`, 200000]] as const).map(([count, campus, date, offset]) =>
      `${numbers(count)} INSERT INTO appointments(${appointmentColumns})
       SELECT 'noise-'||(${offset}+x),'student-'||(${offset}+x),'Bench historical booking','${campus}',
       '','笔记本','Lenovo','','unknown','系统',${date},'19:00–19:30','completed','unrepaired','onsite',
       '2026-11-05T16:00:00.000Z',printf('%064d',${offset}+x),'2020-01-01','2020-01-01','2020-01-01','fixture' FROM n`),
    `INSERT INTO appointments(${appointmentColumns}) VALUES('${target}','20269991','Bench appointment','南湖','','笔记本','Lenovo','','unknown','系统',
      '${day}','19:00–19:30','booked',NULL,'booking','2026-11-05T16:00:00.000Z',printf('%064d',999999),'${day}','${day}','${day}','fixture')`,
    'DELETE FROM appointment_contact_index_pending', // All seeded historical contact fields are empty.
    `${numbers(attendanceDays)} INSERT INTO attendance_events(id,type,policy_code,policy_version,campus_id,business_date,starts_at,ends_at,created_at)
      SELECT 'old-duty-'||x||'-'||campus.id,'duty','duty','1',campus.id,date('2026-10-01','-'||(x-1)||' days'),
      date('2026-10-01','-'||(x-1)||' days')||'T11:00:00Z', date('2026-10-01','-'||(x-1)||' days')||'T13:00:00Z','2000-01-01'
      FROM n CROSS JOIN campuses campus WHERE campus.id IN ('campus-nanhu','campus-hunnan')`,
    `${numbers(counts.attendance)}, actors AS (
        SELECT member_id, CASE home_campus WHEN '浑南' THEN 'campus-hunnan' ELSE 'campus-nanhu' END AS campus,
          row_number() OVER (ORDER BY account) AS num FROM staff_accounts WHERE account NOT IN ('${admin}','${member}')
      ) INSERT INTO attendance_records(id,member_id,event_id,dedupe_key,occurred_at,recorded_at,method,primary_department_id_snapshot)
      SELECT 'checkin-'||x,actors.member_id,event.id,'historical-'||x,event.starts_at,event.starts_at,'manual','dept-hardware' FROM n
        JOIN actors ON actors.num=1+(x-1)%${counts.accounts - 2}
        JOIN attendance_events event ON event.id='old-duty-'||(1+(x-1)/${counts.accounts - 2})||'-'||actors.campus`,
    `${numbers(counts.audits)} INSERT INTO audit_events(id,actor_member_id,actor_account,action,source_ref,occurred_at)
      SELECT 'repair-audit-'||x,'member-${technician}','${technician}','repair.finish',
        json_object('module','repairs','type','appointment','id','noise-'||(1+(x-1)%${history})),
        date('2020-01-01','+'||((1+(x-1)%${history})%1000)||' days') FROM n`,
    ...(historical ? ["UPDATE appointments SET signature='[[{\"x\":0.2,\"y\":0.4},{\"x\":0.6,\"y\":0.7}]]' WHERE status='completed'"] : [])
  ];
  for (const statement of statements) await db.prepare(statement).run();
  const actual = await db.prepare(`SELECT
    (SELECT count(*) FROM staff_accounts) AS accounts,
    (SELECT count(*) FROM member_department_memberships) AS memberships,
    (SELECT count(*) FROM appointments) AS appointments,
    (SELECT count(*) FROM attendance_records) AS attendance,
    (SELECT count(*) FROM audit_events WHERE id LIKE 'repair-audit-%') AS audits`).first<typeof counts>();
  if (!actual || Object.entries(counts).some(([key, count]) => actual[key as keyof typeof counts] !== count))
    throw new Error('D1 fixture counts differ from the benchmark contract');
  // Password hashes use a per-run salt. Fingerprint the logical input, omitting hashes.
  const hash = createHash('sha256').update(statements.join('\n').replace(/scrypt\$[^'\n]+/g, 'password-hash')).digest('hex');
  // This includes index pages. D1 does not expose a reliable per-index total.
  const { size_after: storageBytes } = (await db.prepare('SELECT 1').all()).meta;
  return { counts, hash, ...(Number.isSafeInteger(storageBytes) && storageBytes >= 0 ? { storageBytes } : {}) };
}
