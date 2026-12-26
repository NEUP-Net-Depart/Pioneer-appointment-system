import { statsQuery } from '../src/lib/validation.ts';
import { compareDemand } from '../frontend/staff-react/service-comparison.ts';
import { staffActor } from './fixtures/staff-services.ts';
import { checkProperty } from './fixtures/workflow-seed.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { database, seedAppointment, seedStaff } from './helpers/database.ts';
import { statsRepository } from '../src/db/stats.ts';
import { appointmentRepository } from '../src/db/appointments.ts';
import { statsService } from '../src/services/stats.ts';
import { addDays } from '../shared/time.ts';

test('recent statistics include both date boundaries, exclude future dates, and scope every aggregate', async () => {
  const db = database();
  try {
    seedStaff(db, '20260001');
    const today = '2026-11-06';
    const addMembership = db.sqlite.prepare(`
      INSERT INTO member_department_memberships
        (id,member_id,department_id,assignment_type,is_primary,position_code,effective_from,effective_to,created_at)
      VALUES (?,'member-20260001','dept-hardware',?,?,?,?,?,'2026-01-01')
    `);
    addMembership.run('previous', 'primary', 1, 'head', '2026-01-01', today);
    addMembership.run('current', 'primary', 1, 'member', today, null);
    addMembership.run('exchange', 'exchange', 0, 'member', today, null);
    for (const offset of [-30, -29, -7, -6, -1, 0, 1])
      seedAppointment(db, {
        id: `day${offset}`,
        date: addDays(today, offset),
        status: 'completed',
        outcome: 'repaired',
        assigned_to: '20260001',
        source: 'onsite',
        registered_by: '20260001'
      });
    seedAppointment(db, {
      id: 'other-campus',
      date: today,
      campus: '浑南',
      status: 'completed',
      source: 'onsite',
      registered_by: '20260001'
    });
    let instant = new Date('2026-11-05T16:00:00.000Z'); // Shanghai midnight, still November 5 in UTC.
    const actor = staffActor();
    const service = statsService(statsRepository(db), appointmentRepository(db), () => instant, {
      scopedActor: async (value) => value
    });
    for (const [query, total] of [
      [{ range: '7' }, 3],
      [{ range: '30' }, 5],
      [{ range: 'term' }, 6],
      [{ range: 'schoolYear' }, 6],
      [{ range: 'all' }, 7],
      [{ range: '7', day: addDays(today, 1) }, 1]
    ] as const) {
      const result = await service.summary(query, actor);
      assert.equal(result.total, total);
      assert.equal(result.completed, total);
      assert.equal(result.onsite, total);
      assert.equal(result.unresolved,0);
      assert.deepEqual(result.faultResults, { 系统:{partial:0,unresolved:0} });
      assert.equal(result.repairSuccessRate, 100);
      assert.equal(
        Object.values(result.daily).reduce((n, row) => n + row.total, 0),
        total
      );
      assert.deepEqual(result.campuses, { 南湖: total });
      assert.deepEqual(result.faults, { 系统: total });
      assert.deepEqual(result.technicians['20260001'], {
        assignedToName: '20260001',
        studentId: '20260001',
        identity: { code: 'member', label: '硬件部部员' },
        started: total,
        completed: total
      });
    }
    instant = new Date('2026-11-05T15:59:59.999Z');
    const beforeMidnight = await service.summary({ range: '7' }, actor);
    assert.deepEqual(Object.keys(beforeMidnight.daily), ['2026-10-30', '2026-10-31', '2026-11-05']);
    assert.deepEqual(beforeMidnight.technicians['20260001'].identity, {
      code: 'head',
      label: '硬件部部长'
    });
    instant = new Date('2026-11-05T16:00:00.000Z');
    const afterMidnight = await service.summary({ range: '7' }, actor);
    assert.deepEqual(Object.keys(afterMidnight.daily), ['2026-10-31', '2026-11-05', '2026-11-06']);
    db.sqlite.prepare("UPDATE member_department_memberships SET effective_to=? WHERE id='current'").run(today);
    const exchangeOnly = await service.summary({ range: '7' }, actor);
    assert.deepEqual(exchangeOnly.technicians['20260001'].identity, { code: 'exchange', label: '交流维修' });
    db.sqlite.prepare("UPDATE member_department_memberships SET effective_to=? WHERE id='exchange'").run(today);
    const noIdentity = await service.summary({ range: '7' }, actor);
    const { identity, started, completed } = noIdentity.technicians['20260001'];
    assert.deepEqual({ identity, started, completed }, { identity: null, started: 3, completed: 3 });
    db.sqlite.prepare("INSERT INTO member_special_identities VALUES ('member-20260001','retired_elder',?,date('now','+8 hours','+1 year'))").run(instant.toISOString());
    const afterRetirement = await service.summary({ range: '7' }, actor);
    assert.deepEqual(afterRetirement.technicians['20260001'].identity, {
      code: 'retired_elder',
      label: '退休老登'
    });
  } finally {
    db.sqlite.close();
  }
  await checkProperty(
    (fc) =>
      fc.asyncProperty(
        fc.array(
          fc.record({
            offset: fc.integer({ min: -40, max: 2 }),
            campus: fc.constantFrom('南湖', '浑南')
          }),
          { maxLength: 20 }
        ),
        async (rows) => {
          const generated = database();
          try {
            seedStaff(generated, '20260001');
            rows.forEach((item, index: number) =>
              seedAppointment(generated, {
                id: `property-${index}`,
                campus: item.campus,
                date: addDays('2026-11-06', item.offset),
                status: 'completed',
                outcome: 'repaired',
                assigned_to: '20260001',
                source: 'onsite',
                registered_by: '20260001'
              })
            );
            const service = statsService(
              statsRepository(generated),
              appointmentRepository(generated),
              () => new Date('2026-11-06T02:00:00Z'),
              { scopedActor: async (actor) => actor }
            );
            const actor = staffActor();
            for (const days of [7, 30]) {
              const expected = rows.filter(
                (row) => row.campus === '南湖' && row.offset > -days && row.offset <= 0
              ).length;
              const actual = await service.summary({ range: String(days) }, actor);
              assert.equal(actual.total, expected);
              assert.equal(actual.completed, expected);
              assert.equal(
                Object.values(actual.daily).reduce((sum, row) => sum + row.total, 0),
                expected
              );
              assert.ok(!Object.hasOwn(actual.campuses, '浑南'));
            }
          } finally {
            generated.sqlite.close();
          }
        }
      ),
    30
  );
});

test('service analysis reconciles school-year, campus and outcome counts without future bookings',async t=>{
  const db=database();
  t.after(()=>db.sqlite.close());
  seedStaff(db,'20260001');
  const service=statsService(statsRepository(db),appointmentRepository(db),()=>new Date('2027-03-02T03:00:00Z'),{scopedActor:async value=>value});
  const actor=staffActor({authorizedCampuses:['南湖','浑南']});
  for(const [date,campus,outcome] of [
    ['2026-08-31','南湖','unrepaired'],
    ['2026-09-01','南湖','partially_repaired'],
    ['2027-03-01','浑南','unrepaired'],
    ['2027-03-02','南湖','repaired'],
    ['2027-03-03','南湖','unrepaired']
  ] as const) seedAppointment(db,{id:date,campus,date,status:'completed',outcome,source:'onsite',registered_by:'20260001'});
  seedAppointment(db,{id:'cancelled',date:'2027-03-01',campus:'南湖',status:'cancelled',source:'onsite',registered_by:'20260001'});
  const year=await service.summary({range:'schoolYear'},actor);
  assert.deepEqual(year.campuses,{南湖:3,浑南:1});
  assert.deepEqual(year.faultResults,{系统:{partial:1,unresolved:1}});
  assert.equal(year.repairSuccessRate,33);
  assert.deepEqual(year.daily['2027-03-01'],{total:2,completed:1,cancelled:1});
  const spring=await service.summary({range:'term',campus:'南湖'},actor);
  assert.equal(spring.total,2);
  assert.equal(spring.repairSuccessRate,100);
  assert.deepEqual(spring.faultResults,{系统:{partial:0,unresolved:0}});
});

test('dashboard uses valid intervals only and traces cross-day inventory to the scoped arrival date',async t=>{
  const db=database();
  t.after(()=>db.sqlite.close());
  seedStaff(db,'20260001');
  const service=statsService(statsRepository(db),appointmentRepository(db),()=>new Date('2026-11-06T16:00:00Z'),{scopedActor:async value=>value});
  const booking={date:'2026-11-05',source:'onsite',registered_by:'20260001',received_at:'2026-11-05T12:00:00Z'};
  seedAppointment(db,{...booking,id:'completed',status:'completed',started_at:'2026-11-05T12:13:00Z',completed_at:'2026-11-05T13:30:00Z'});
  seedAppointment(db,{...booking,id:'invalid',status:'completed',started_at:'2026-11-05T11:00:00Z',completed_at:'2026-11-05T10:00:00Z'});
  seedAppointment(db,{...booking,id:'open',status:'booked'});
  seedAppointment(db,{...booking,id:'elsewhere',status:'booked',campus:'浑南'});
  const report=await service.summary({range:'7'},staffActor());
  assert.equal(report.averageRepair,77);
  assert.equal(report.averageWait,13);
  assert.equal(report.repairSamples,1);
  assert.equal(report.waitSamples,1);
  assert.equal(report.overnight,1);
  assert.deepEqual(report.firstBacklog,{date:'2026-11-05',campus:'南湖',count:1});
  assert.equal(report.duty,undefined);
});

test('demand comparison excludes the current day and requires two complete seven-day windows',()=>{
  const daily={'2026-09-30':{total:8},'2026-10-07':{total:2},'2026-10-13':{total:1},'2026-10-14':{total:99}};
  assert.deepEqual(compareDemand(daily,'2026-09-30','2026-10-14'),{previous:8,recent:3,delta:-5});
  assert.equal(compareDemand(daily,'2026-10-01','2026-10-14'),null);
  assert.equal(compareDemand(daily,'',''),null);
});

test('dashboard calendar windows are Shanghai to date and distinguish calendar and school years', async t=>{
  const db=database();
  t.after(()=>db.sqlite.close());
  const service=statsService(statsRepository(db),appointmentRepository(db),()=>new Date('2026-12-31T16:00:00Z'),{scopedActor:async value=>value});
  seedStaff(db,'20260001');
  for(const date of ['2026-08-31','2026-09-01','2026-12-27','2026-12-28','2027-01-01','2027-01-02']) seedAppointment(db,{id:date,date,status:'completed',source:'onsite',registered_by:'20260001'});
  for(const [range,first,total] of [['today','2027-01-01',1],['week','2026-12-28',2],['month','2027-01-01',1],['year','2027-01-01',1],['term','2026-09-01',4],['schoolYear','2026-09-01',4]] as const) {
    const result=await service.summary(statsQuery({range}),staffActor());
    assert.deepEqual([result.first,result.last,result.total],[first,'2027-01-01',total]);
  }
  assert.throws(()=>statsQuery({range:'constructor'}));
});

test('single-day slots, multi-campus weekdays and duration thresholds reconcile with totals', async t=>{
  const db=database();
  t.after(()=>db.sqlite.close());
  seedStaff(db,'20260001');
  const service=statsService(statsRepository(db),appointmentRepository(db),()=>new Date('2026-11-06T09:00:00Z'),{scopedActor:async value=>value});
  const actor=staffActor({authorizedCampuses:['南湖','浑南']});
  const booking={date:'2026-11-05',status:'completed',received_at:'2026-11-05T11:00:00Z',started_at:'2026-11-05T11:30:00Z',completed_at:'2026-11-05T12:30:00Z'} as const;
  seedAppointment(db,{...booking,id:'one'});
  seedAppointment(db,{...booking,id:'two',campus:'浑南',time_slot:'20:00–20:30',received_at:'2026-11-05T10:59:59Z',completed_at:'2026-11-05T12:30:01Z'});
  seedAppointment(db,{...booking,id:'three',source:'onsite',registered_by:'20260001',started_at:null});
  const date=await service.summary({day:booking.date},actor);
  assert.deepEqual(date.demand.map(row=>row.label),['19:00–19:30','20:00–20:30','现场登记']);
  assert.deepEqual([date.repairSamples,date.waitSamples,date.longWait,date.longRepair],[2,2,1,1]);
  const week=await service.summary({range:'week'},actor);
  assert.deepEqual(week.demand.map(row=>[row.label,row.days,row.total]),[['周四',1,3]]);
  const campus=await service.summary({range:'week',campus:'南湖'},actor);
  assert.equal(campus.demand[0].total,2);
  assert.equal(campus.longWait,0);
});
