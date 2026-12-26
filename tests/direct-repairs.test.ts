import { present } from './helpers/present.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { seedPhoto } from './helpers/database.ts';
import { repairScenario, repairModel } from './fixtures/repair-scenario.ts';
import { appointmentPatch } from '../src/lib/validation.ts';
import { verifyStaffSchema } from '../src/db/staff-readiness.ts';
import { encryptText } from '../src/lib/privacy.ts';
import { staffSceneAllowed } from '../shared/staff-access.ts';
import { statsRepository } from '../src/db/stats.ts';
import { workloadRepository } from '../src/db/staff-platform/workload.ts';
import { dutyWeekKey } from '../shared/time.ts';
function patch(input: Parameters<typeof appointmentPatch>[0]) {return appointmentPatch({requestId:crypto.randomUUID(),...input});}

test('field home and board prefer the authorized home campus and validate every explicit campus',async t=>{
  const {db,users,staff,order}=repairScenario(t);
  order('nanhu');order('hunnan',{campus:'浑南'});
  for(const account of ['20260001','20260003']) {
    const actor=present(await users.find(account));
    for(const read of [staff.field.home,staff.field.board]) {
      const data=await read(actor);
      assert.equal(data.campusId,account==='20260001'?'campus-nanhu':'campus-hunnan');
      await assert.rejects(read(actor,{campusId:account==='20260001'?'campus-hunnan':'南湖'}),{status:403});
    }
  }
  db.sqlite.exec("INSERT INTO staff_campus_grants VALUES('20260001','浑南')");
  const actor=present(await users.find('20260001'));
  const first=actor.authorizedCampuses[0]==='南湖'?'campus-nanhu':'campus-hunnan';
  for(const read of [staff.field.home,staff.field.board]) {
    for(const [homeCampus,expected] of [
      ['南湖','campus-nanhu'],['浑南','campus-hunnan'],
      ['campus-nanhu','campus-nanhu'],['campus-hunnan','campus-hunnan'],
      ['',first],[null,first],['unknown',first]
    ] as const) {
      const data=await read({ ...actor, homeCampus } as typeof actor);
      assert.equal(data.campusId,expected,String(homeCampus));
      if(read===staff.field.board) { assert.deepEqual((data as Awaited<ReturnType<typeof staff.field.board>>).appointments.map(row=>row.id),[expected==='campus-nanhu'?'nanhu':'hunnan']); }
    }
    for(const campus of ['南湖','campus-nanhu','浑南','campus-hunnan']) {
      const data=await read(actor,{campusId:campus});
      assert.equal(data.campusId,['南湖','campus-nanhu'].includes(campus)?'campus-nanhu':'campus-hunnan');
    }
    for(const campusId of ['unknown',''])await assert.rejects(read(actor,{campusId}),{status:403});
    const restricted={...actor,homeCampus:'浑南',authorizedCampuses:['南湖']};
    assert.equal((await read(restricted)).campusId,'campus-nanhu');
    await assert.rejects(read(restricted,{campusId:'浑南'}),{status:403});
    await assert.rejects(read({...actor,authorizedCampuses:[]}),{status:403});
  }
});

test('changing the working campus scopes repairs, reception, photos and duties together',async t=>{
  const {db,users,staff,order,calendar}=repairScenario(t);
  db.sqlite.exec("INSERT INTO staff_campus_grants VALUES('20260001','浑南')");
  db.sqlite.prepare("UPDATE member_department_memberships SET position_code='head' WHERE member_id='member-20260002'").run();
  const actor=present(await users.find('20260001'));
  const head=present(await users.find('20260002'));
  const roster=await staff.saveRosterWeek(head,{
    weekStart:dutyWeekKey(calendar.serviceDay), campusId:'campus-nanhu', dutyType:'repair',
    revision:-1, requestId:crypto.randomUUID(),
    assignments:[{memberId:actor.memberId, businessDate:calendar.serviceDay, startAt:'19:00', endAt:'21:00'}]
  });
  for(const [suffix,campus] of [['nanhu','南湖'],['hunnan','浑南']]) {
    order('waiting-'+suffix,{campus});
    order('received-'+suffix,{campus,received_at:'2026-11-05T11:00:00Z',received_by:actor.account});
    order('repair-'+suffix,{campus,status:'in_progress',assigned_to:actor.account,started_at:'2026-11-05T11:00:00Z'});
    order('photos-'+suffix,{campus,photo_deferred_by:actor.account});
  }
  for(const read of [staff.field.home,staff.field.board]) {
    for(const suffix of ['nanhu','hunnan']) {
      const data=await read(actor,{campusId:'campus-'+suffix});
      assert.deepEqual(data.repairs.map(row=>row.id),['repair-'+suffix]);
      assert.deepEqual(data.pendingPhotos.map(row=>row.id),['photos-'+suffix]);
      assert.deepEqual(data.todayDuties.map(row=>row.id),suffix==='nanhu' ? [roster.assignments[0].id] : []);
      if(read===staff.field.board) { assert.deepEqual((data as Awaited<ReturnType<typeof staff.field.board>>).appointments.map(row=>row.id).sort(),['photos-'+suffix,'received-'+suffix,'repair-'+suffix,'waiting-'+suffix].sort()); }
    }
  }
});

test('field attendance follows the actual member, day and campus without live presence',async t=>{
  const {db,users,staff,calendar}=repairScenario(t,{time:'19:10'});
  db.sqlite.prepare("UPDATE member_department_memberships SET position_code='head' WHERE member_id='member-20260002'").run();
  db.sqlite.prepare("INSERT INTO staff_campus_grants(account,campus) VALUES('20260001','浑南')").run();
  const worker=present(await users.find('20260001')),head=present(await users.find('20260002'));
  const before=await staff.field.home(worker,{campusId:'campus-nanhu'});
  assert.equal(before.attendance,null);
  const event=await staff.createAttendanceEvent(head,{campusId:'campus-nanhu',businessDate:calendar.serviceDay});
  await staff.directCheckIn(head,{campusId:'campus-nanhu',requestId:crypto.randomUUID()});
  const token=await staff.issueAttendanceToken(head,event.id,{revision:event.revision});
  const record=await staff.checkIn(worker,{token:token.token,method:'qr',requestId:crypto.randomUUID()});
  db.sqlite.prepare('DELETE FROM staff_presence WHERE member_id=?').run(worker.memberId);
  assert.equal(present((await staff.field.home(worker,{campusId:'campus-nanhu'})).attendance).id,record.id);
  assert.equal(present((await staff.field.board(worker,{campusId:'campus-nanhu'})).attendance).id,record.id);
  assert.equal((await staff.field.home(worker,{campusId:'campus-hunnan'})).attendance,null);
  assert.equal(present((await staff.field.home(head,{campusId:'campus-nanhu'})).attendance).memberId,head.memberId);
  calendar.moveTo(calendar.nextDay,'19:10');
  assert.equal((await staff.field.home(worker,{campusId:'campus-nanhu'})).attendance,null);
});

test('full student ID finds authorized current and historical orders through records and scan search',async t=>{
  const studentId='01234567';
  const {users,service,scan,order,calendar}=repairScenario(t,{studentId});
  const actor=present(await users.find('20260001'));
  const current='reserve020261105-01', history='reserve020261029-01';
  order(current);
  order(history,{date:calendar.previousServiceDay,status:'completed',outcome:'unrepaired'});
  order('reserve120261029-01',{campus:'浑南',date:calendar.previousServiceDay,status:'expired'});
  order('reserve020261105-02',{student_id:'101234567'});
  const records=await service.list({q:studentId},actor);
  assert.deepEqual(records.items.map(item=>item.id),[current,history]);
  assert.equal((await service.list({q:studentId.slice(0,-1)},actor)).filteredCounts.all,0);
  const candidates=await scan.search({q:' '+studentId+' ',campusId:'campus-nanhu'},actor);
  assert.deepEqual(candidates.items.map(item=>item.id),[current,history]);
  assert.deepEqual(Object.keys(candidates.items[0]),['id','campus','date','timeSlot','status','outcome']);
  assert.equal(present(candidates.items.find(item=>item.id===history)).outcome,'unrepaired');
  assert.equal((await scan.search({q:studentId,mode:'number'},actor)).items.length,0);
  assert.equal((await scan.search({q:'reserve'+studentId},actor)).items.length,0);
  await assert.rejects(scan.search({q:studentId,campusId:'campus-hunnan'},actor),{status:403});
});

test('hardware staff can receive multiple orders after hours and hand over across days without attendance',async t=>{
  await repairModel(t);
  const {db,users,repo,staff,service,order,calendar}=repairScenario(t);
  await verifyStaffSchema(db);
  const one=present(await users.find('20260001')),two=present(await users.find('20260002')),other=present(await users.find('20260003'));
  for(const id of ['a','b']) {
    order(id);seedPhoto(db,id+'f',id,'front','20260002');seedPhoto(db,id+'b',id,'back','20260002');
    const result=await service.update(id,patch({revision:0,status:'in_progress',frontPhotoId:id+'f',backPhotoId:id+'b'}),one);
    assert.ok('assignedMemberId' in result);
    assert.equal(result.assignedMemberId,one.memberId);
  }
  assert.equal((await repo.inProgress('20260001')).length,2);
  assert.equal(present(db.sqlite.prepare('SELECT COUNT(*) AS n FROM attendance_records').get()).n,0);
  await assert.rejects(staff.field.detail(other,'a'),{status:403});
  order('missed');
  const before=await repo.find('a');
  calendar.moveTo(calendar.nextDay,'10:00');
  await assert.rejects(service.update('missed',patch({revision:0,status:'in_progress',photosCaptured:true,uploadTimedOut:true}),one),{status:409});
  await staff.field.board(one);
  assert.equal(present((await repo.find('missed'))).status,'expired');
  const transferred=await service.transfer('a',{revision:present(before).revision,requestId:crypto.randomUUID(),receivedDevice:true},two);
  assert.equal(transferred.assignedMemberId,two.memberId);
  assert.equal(transferred.frontPhotoId,present(before).frontPhotoId);
  assert.equal(transferred.startedAt,present(before).startedAt);
  assert.equal(transferred.date,calendar.serviceDay);
  assert.equal((await staff.field.detail(two,'a')).businessDate,calendar.nextDay);
  await assert.rejects(service.update('a',patch({revision:transferred.revision,status:'completed',outcome:'repaired',repairNote:'完成'}),one),{status:403});
  const finished=await service.update('a',patch({revision:transferred.revision,status:'completed',outcome:'partially_repaired',repairNote:'系统已修复，键盘仍需更换'}),two);
  assert.equal(finished.outcome,'partially_repaired');
  const corrected=await service.update('a',patch({revision:finished.revision,action:'correct',outcome:'unrepaired',repairNote:'复核后系统仍有故障'}),two);
  assert.ok('assignedMemberId' in corrected);
  assert.equal(corrected.assignedMemberId,two.memberId);
  const audit=db.sqlite.prepare("SELECT before_json,after_json FROM audit_events WHERE action='repairs.corrected'").get();
  assert.equal(JSON.parse(String(present(audit).before_json)).outcome,'partially_repaired');
  assert.equal(JSON.parse(String(present(audit).after_json)).repairNote,'复核后系统仍有故障');
  const contacts=db.sqlite.prepare("SELECT before_json,after_json FROM audit_events WHERE action='customer.contact.read'").all();
  assert.ok(contacts.length>0);assert.ok(contacts.every(row=>row.before_json===null && row.after_json===null));
  const listing=await staff.field.projectList(one,[present(await repo.find('a'))]);
  assert.equal(Object.hasOwn(listing[0],'social'),false);
  const workload = await workloadRepository({ db }).memberRepairWorkload(
    [one.memberId, two.memberId], '2026-10-31T16:00:00.000Z', new Date().toISOString()
  );
  assert.deepEqual(workload.map(row => ({ ...row })), [
    { memberId: one.memberId, total: 2, monthly: 2 },
    { memberId: two.memberId, total: 1, monthly: 1 }
  ]);
});

test('maintenance affairs reception and manager completion preserve the hardware owner, repair statistics and operation audit',async t=>{
  const {db,users,staff,service,order,calendar}=repairScenario(t);
  db.sqlite.exec("UPDATE member_department_memberships SET department_id='dept-office' WHERE id='post-20260001'");
  db.sqlite.exec("INSERT INTO member_department_memberships(id,member_id,department_id,assignment_type,is_primary,effective_from,created_at) VALUES('affairs','member-20260001','dept-office','maintenance_affairs',0,'2026-01-01','2026-01-01')");
  const office=present(await users.find('20260001')),hardware=present(await users.find('20260002'));
  order('joint');
  seedPhoto(db,'joint-front','joint','front',office.account);
  seedPhoto(db,'joint-back','joint','back',office.account);
  await assert.rejects(service.update('joint',patch({revision:0,status:'in_progress',frontPhotoId:'joint-front',backPhotoId:'joint-back'}),office),{status:403});
  const input={revision:0,requestId:crypto.randomUUID(),frontPhotoId:'joint-front',backPhotoId:'joint-back'};
  const received=await service.receive('joint',input,office);
  assert.equal(received.status,'booked');assert.equal(received.assignedMemberId,'');assert.equal(received.startedAt,null);
  assert.equal(received.receivedBy,office.account);
  assert.equal((await service.receive('joint',input,office)).revision,received.revision);
  await assert.rejects(service.update('joint',patch({revision:received.revision,status:'cancelled'}),office),{status:409});
  calendar.moveTo(calendar.nextDay,'10:00');
  const board=await staff.field.board(hardware);
  assert.ok(board.appointments.some(row=>row.id==='joint' && row.status==='booked'));
  const started=await service.update('joint',patch({revision:received.revision,status:'in_progress',verification:{brand:'不应覆盖',model:'',warranty:'unknown',liquidMetal:'unknown'}}),hardware);
  assert.ok('assignedMemberId' in started);
  for(const key of ['receivedAt','receivedBy','frontPhotoId','backPhotoId','brand'] as const)assert.equal(started[key],received[key]);
  assert.equal(started.assignedMemberId,hardware.memberId);
  await assert.rejects(service.transfer('joint',{revision:started.revision,requestId:crypto.randomUUID(),receivedDevice:true},office),{status:403});
  assert.equal((await staff.field.detail(office,'joint')).canFinish,false);
  assert.equal((await staff.field.detail(hardware,'joint')).canFinish,true);
  await assert.rejects(service.update('joint',patch({revision:started.revision,status:'completed',outcome:'repaired',repairNote:'越权结束'}),office),{status:403});
  db.sqlite.exec("UPDATE member_department_memberships SET position_code='head' WHERE id='post-20260001'");
  const manager=present(await users.find(office.account));
  assert.equal((await staff.field.detail(manager,'joint')).canFinish,true);
  order('elsewhere',{campus:'浑南',date:calendar.serviceDay,status:'in_progress',assigned_to:hardware.account});
  await assert.rejects(service.update('elsewhere',patch({revision:0,status:'completed',outcome:'repaired',repairNote:'越校区结束'}),manager),{status:403});
  const finished=await service.update('joint',patch({revision:started.revision,status:'completed',outcome:'repaired',repairNote:'维修完成'}),manager);
  assert.ok('assignedMemberId' in finished);
  assert.equal(finished.receivedBy,office.account);assert.equal(finished.assignedMemberId,hardware.memberId);
  assert.equal(finished.assignedTo,hardware.account);assert.equal(finished.startedAt,started.startedAt);
  const {technicians}=await statsRepository(db).aggregate({campuses:['南湖']});
  assert.deepEqual(technicians.map(row=>[row.account,row.completed]),[[hardware.account,1]]);
  const actions=db.sqlite.prepare("SELECT action,actor_member_id,actor_account,occurred_at,before_json,after_json FROM audit_events WHERE json_extract(source_ref,'$.id')=? AND action IN ('repairs.received','repairs.started','repairs.completed') ORDER BY rowid").all('joint');
  assert.deepEqual(actions.map(row=>[row.action,row.actor_account]),[['repairs.received',office.account],['repairs.started',hardware.account],['repairs.completed',manager.account]]);
  assert.equal(JSON.parse(String(actions[0].after_json)).assignedTo,'');
  assert.equal(JSON.parse(String(actions[1].before_json)).receivedBy,office.account);
  const completion=actions[2];
  assert.equal(completion.actor_member_id,manager.memberId);
  assert.equal(completion.occurred_at,new Date().toISOString());
  assert.equal(finished.completedAt,completion.occurred_at);
  assert.equal(JSON.parse(String(completion.before_json)).assignedTo,hardware.account);
  assert.equal(JSON.parse(String(completion.after_json)).assignedTo,hardware.account);
  assert.equal(present(db.sqlite.prepare('SELECT COUNT(*) n FROM repair_intake_records WHERE appointment_id=?').get('joint')).n,1);
});

test('current memberships and campuses enforce reception and repair capabilities, including office members with a hardware exchange post',async t=>{
  const {db,users,repo,staff,service,order,calendar}=repairScenario(t);
  const actor=present(await users.find('20260001'));order('permissions');
  const start=()=>service.update('permissions',patch({revision:0,status:'in_progress',photosCaptured:true,uploadTimedOut:true}),actor);
  const receive=()=>service.receive('permissions',{revision:0,requestId:crypto.randomUUID(),photosCaptured:true,uploadTimedOut:true},actor);
  db.sqlite.exec("UPDATE member_department_memberships SET department_id='dept-network' WHERE id='post-20260001'");
  await assert.rejects(start(),{status:403});await assert.rejects(receive(),{status:403});
  await assert.rejects(staff.field.requireIntake(actor,present(await repo.find('permissions'))),{status:403});
  db.sqlite.exec("UPDATE member_department_memberships SET department_id='dept-office' WHERE id='post-20260001'");
  db.sqlite.exec("INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at) VALUES('secondary-hardware','member-20260001','dept-hardware','member','exchange',0,'2026-01-01','2026-01-01')");
  order('exchange');
  const received=await service.receive('exchange',{revision:0,requestId:crypto.randomUUID(),photosCaptured:true,uploadTimedOut:true},actor);
  const started=await service.update('exchange',patch({revision:received.revision,status:'in_progress'}),actor);
  assert.ok('assignedMemberId' in started);
  assert.equal(started.assignedMemberId,actor.memberId);
  db.sqlite.prepare("UPDATE member_department_memberships SET effective_to=? WHERE id='secondary-hardware'").run(calendar.serviceDay);
  await assert.rejects(start(),{status:403});
  db.sqlite.prepare("UPDATE member_department_memberships SET effective_to=NULL,effective_from=? WHERE id='secondary-hardware'").run(calendar.nextDay);
  await assert.rejects(start(),{status:403});
  db.sqlite.exec("UPDATE member_department_memberships SET effective_from='2026-01-01',assignment_type='exchange' WHERE id='secondary-hardware'");
  order('elsewhere',{campus:'浑南'});
  await assert.rejects(service.receive('elsewhere',{revision:0,requestId:crypto.randomUUID(),photosCaptured:true,uploadTimedOut:true},actor),{status:403});
  db.sqlite.exec("UPDATE departments SET enabled=0 WHERE id='dept-hardware'");
  await assert.rejects(start(),{status:403});
  db.sqlite.exec("UPDATE departments SET enabled=1 WHERE id='dept-hardware'; UPDATE members SET status='inactive' WHERE id='member-20260001'");
  await assert.rejects(start(),{status:401});
});

test('staff with read access, including administrators, can open today work within campus without receiving or starting repairs',async t=>{
  const {db,users,staff,service,order}=repairScenario(t);
  db.sqlite.exec("UPDATE member_department_memberships SET department_id='dept-network' WHERE id='post-20260001'");
  db.sqlite.exec("INSERT INTO staff_accounts(account,name,role,home_campus,password_hash,created_at,protected) VALUES('root001','系统管理员','superadmin','南湖','test','2026-01-01',1); INSERT INTO staff_campus_grants VALUES('root001','南湖')");
  order('visible');order('elsewhere',{campus:'浑南'});
  for(const account of ['20260001','root001']) {
    const actor=present(await users.find(account)),board=await staff.field.board(actor);
    assert.ok(board.contexts.some(context=>context.id==='today'));
    assert.ok(board.navigation.some(entry=>entry.id==='workbench'));
    assert.equal(staffSceneAllowed({permissions:board.permissions},board,'today'),true);
    assert.deepEqual(board.appointments.map(row=>row.id),['visible']);
    await assert.rejects(staff.field.board(actor,{campusId:'campus-hunnan'}),{status:403});
    const input={revision:0,requestId:crypto.randomUUID(),photosCaptured:true,uploadTimedOut:true};
    await assert.rejects(service.receive('visible',input,actor),{status:403});
    await assert.rejects(service.update('visible',patch({...input,status:'in_progress'}),actor),{status:403});
  }
});

test('appointment archive preserves the first registration, filters campuses and restricts contact history',async t=>{
  const {db,users,staff,service,order}=repairScenario(t);
  db.sqlite.exec("UPDATE member_department_memberships SET position_code='head' WHERE id='post-20260002'; INSERT INTO staff_accounts(account,name,role,home_campus,password_hash,created_at,protected) VALUES('root001','系统管理员','superadmin','南湖','test','2026-01-01',1); INSERT INTO staff_campus_grants VALUES('root001','南湖')");
  const leader=present(await users.find('20260002')),admin=present(await users.find('root001'));
  const range={first:'2026-11-01',last:'2026-11-30'};
  order('original');order('elsewhere',{campus:'浑南'});
  db.sqlite.exec("UPDATE appointments SET issue='first issue' WHERE id='original'");
  await service.edit('original',{revision:0,requestId:crypto.randomUUID(),issue:'corrected once'},leader);
  const detail=await service.edit('original',{revision:1,requestId:crypto.randomUUID(),issue:'corrected twice',social:'new-contact'},leader);
  assert.equal(detail.original?.issue,'first issue');
  const ordinary=present(await users.find('20260001'));
  await assert.rejects(staff.field.archive(ordinary,range),{status:403});
  const limited=await staff.field.archive(leader,{...range,contacts:true});
  assert.equal(limited.sheets.length,4);
  assert.equal(limited.sheets[0].rows.length,1);
  assert.ok(limited.sheets[0].rows[0].includes('corrected twice'));
  assert.ok(limited.sheets[1].rows[0].includes('first issue'));
  assert.doesNotMatch(JSON.stringify(limited),/private-contact|new-contact|enc\$|elsewhere/);
  const full=await staff.field.archive(admin,range);
  assert.ok(full.sheets[1].rows[0].includes('private-contact'));
  assert.ok(full.sheets[0].rows[0].includes('new-contact'));
  assert.ok(full.sheets[3].rows.some(row=>row.includes('new-contact')));
  assert.doesNotMatch(JSON.stringify(full),/enc\$|elsewhere/);
});

test('archive pagination handles tied timestamps and checks scope for each batch',async t=>{
  const {db,users,staff,order}=repairScenario(t);
  db.sqlite.exec("UPDATE member_department_memberships SET position_code='head' WHERE id='post-20260002'");
  const leader=present(await users.find('20260002'));
  for(let index=0;index<201;index++) order('page-'+index,{status:index?'cancelled':'booked'});
  db.sqlite.exec("UPDATE appointments SET created_at='2026-10-01T10:00:00.000Z',expires_at='2026-10-02T10:00:00.000Z'");
  const range={first:'2026-11-01',last:'2026-11-30',statuses:['expired','cancelled']};
  const first=await staff.field.archive(leader,range);
  const {cursor,asOf,scope}=first;
  assert.ok(cursor);
  await assert.rejects(staff.field.archive(leader,{...range,cursor,asOf,scope:'invalid'}),{status:409});
  const second=await staff.field.archive(leader,{...range,cursor,asOf,scope});
  assert.equal(second.cursor,null);
  const rows=[...first.sheets[0].rows,...second.sheets[0].rows];
  assert.equal(rows.length,201);
  assert.equal(new Set(rows.map(row=>row[0])).size,201);
  assert.equal(rows.filter(row=>row.includes('已逾期')).length,1);
  assert.equal(db.sqlite.prepare("SELECT count(*) AS total FROM audit_events WHERE action='appointments.archive.requested'").get()?.total,2);
  const exact=await staff.field.archive(leader,{...range,statuses:['cancelled']});
  assert.equal(exact.sheets[0].rows.length,200);
  assert.equal(exact.cursor,null);
});

test('ordinary members receive current repair facts while original evidence and operation history stay scoped to managers',async t=>{
  const {db,users,staff,service,order}=repairScenario(t);
  db.sqlite.exec("UPDATE member_department_memberships SET department_id='dept-office' WHERE id='post-20260002'");
  const hardware=present(await users.find('20260001')),office=present(await users.find('20260002'));
  order('evidence',{signature:'private-signature',note:'private-registration-note'});
  order('elsewhere',{campus:'浑南'});
  await service.update('evidence',patch({revision:0,status:'in_progress',photosCaptured:true,uploadTimedOut:true}),hardware);
  const assertNoEvidence=(item: object | undefined)=>{
    assert.ok(item,'the expected repair must be returned before checking its visible fields');
    for(const key of ['original','repairHistory','signature','note','agreementAt','agreementVersion'])assert.equal(Object.hasOwn(item,key),false,key);
  };
  for(const actor of [hardware,office]) {
    const detail=await staff.field.detail(actor,'evidence');
    assertNoEvidence(detail);
    assert.equal(detail.assignedMemberId,hardware.memberId);
    assertNoEvidence((await staff.field.board(actor)).appointments.find(row=>row.id==='evidence'));
    assertNoEvidence((await service.list({},actor)).items.find(row=>row.id==='evidence'));
  }
  assertNoEvidence((await staff.workbench(hardware)).repairs.find(row=>row.id==='evidence'));
  db.sqlite.exec("UPDATE member_department_memberships SET position_code='head' WHERE id='post-20260002'");
  db.sqlite.exec("INSERT INTO staff_accounts(account,name,role,home_campus,password_hash,created_at,protected) VALUES('root001','系统管理员','superadmin','南湖','test','2026-01-01',1); INSERT INTO staff_campus_grants VALUES('root001','南湖')");
  for(const actor of [present(await users.find(office.account)),present(await users.find('root001'))]) {
    const detail=await staff.field.detail(actor,'evidence');
    assert.equal(present(detail.original).signature,'private-signature');
    assert.equal(present(detail.original).note,'private-registration-note');
    assert.ok(present(present(detail.repairHistory).events).some(event=>event.action==='repairs.started'));
    await assert.rejects(staff.field.detail(actor,'elsewhere'),{status:403});
  }
});

test('unified lookup reuses identity and exact contact search without returning contacts or leaking other campuses',async t=>{
  const {users,scan,order,calendar}=repairScenario(t);
  const actor=present(await users.find('20260001'));
  const social=await encryptText('wechat_exact','00'.repeat(32));
  order('reserve020261105-91',{student_id:'20269918',name:'张三',social});
  order('reserve020261029-92',{date:calendar.previousServiceDay,student_id:'20269919',name:'张三',social,status:'completed',outcome:'unrepaired'});
  for(let i=0;i<12;i++)order('reserve120261105-'+i,{campus:'浑南',student_id:'20269918',name:'张三',social,source:'onsite'});
  for(const query of ['20261105-91','20269918','张三','wechat_exact']) {
    const result=await scan.search({q:query,campusId:'campus-nanhu',mode:query==='wechat_exact' ? 'contact' : undefined},actor);
    assert.ok(result.items.some(row=>row.id==='reserve020261105-91'),query);
    assert.ok(result.items.every(row=>row.campus==='南湖'));
    assert.equal(result.hasMore,false);
    assert.ok(result.items.every(row=>!['phone','social','email','contactValue'].some(key=>Object.hasOwn(row,key))));
    if(query==='wechat_exact')assert.equal(present(result.items.find(row=>row.id==='reserve020261029-92')).outcome,'unrepaired');
  }
  assert.equal((await scan.search({q:'wechat_exac'},actor)).items.length,0);
  assert.ok((await scan.search({q:'张三'},actor)).items.some(row=>row.date===calendar.previousServiceDay));
  await assert.rejects(scan.search({q:'张三',campusId:'campus-hunnan'},actor),{status:403});
});

test('deferred originals stay with the receiver across repair ownership, completion and partial supplements',async t=>{
  const {db,users,repo,staff,service,order,calendar}=repairScenario(t);
  db.sqlite.exec("UPDATE member_department_memberships SET department_id='dept-office' WHERE id='post-20260001'");
  db.sqlite.exec("INSERT INTO member_department_memberships(id,member_id,department_id,assignment_type,is_primary,effective_from,created_at) VALUES('affairs','member-20260001','dept-office','maintenance_affairs',0,'2026-01-01','2026-01-01')");
  order('deferred');const receiver=present(await users.find('20260001')),repairer=present(await users.find('20260002'));
  await assert.rejects(service.receive('deferred',{revision:0,requestId:crypto.randomUUID()},receiver),{status:400});
  const received=await service.receive('deferred',{revision:0,requestId:crypto.randomUUID(),photosCaptured:true,uploadTimedOut:true},receiver);
  const started=await service.update('deferred',patch({revision:received.revision,status:'in_progress'}),repairer);
  const finished=await service.update('deferred',patch({revision:started.revision,status:'completed',outcome:'not_needed',repairNote:'设备无需维修'}),repairer);
  calendar.moveTo(calendar.nextDay,'10:00');
  assert.ok((await staff.field.board(receiver)).pendingPhotos.some(row=>row.id==='deferred'));
  await staff.field.requireIntake(receiver,present(await repo.find('deferred')));
  seedPhoto(db,'df','deferred','front',receiver.account);seedPhoto(db,'db','deferred','back',receiver.account);
  await assert.rejects(service.supplement('deferred',{revision:finished.revision,requestId:crypto.randomUUID(),frontPhotoId:'df'},repairer),{status:403});
  const partial=await service.supplement('deferred',{revision:finished.revision,requestId:crypto.randomUUID(),frontPhotoId:'df'},receiver);
  assert.equal(partial.photoDeferredBy,receiver.account);
  const complete=await service.supplement('deferred',{revision:partial.revision,requestId:crypto.randomUUID(),backPhotoId:'db'},receiver);
  assert.equal(complete.photoDeferredBy,'');assert.equal(complete.status,'completed');assert.equal(complete.outcome,finished.outcome);
  assert.equal(complete.receivedBy,receiver.account);assert.equal(complete.assignedMemberId,repairer.memberId);
  assert.equal((await repo.pendingPhotos(receiver.account,'南湖')).length,0);
});

test('competing starts keep one owner and receipt replay does not create a second start',async t=>{
  const {db,users,repo,service,order}=repairScenario(t);
  order('race');const one=present(await users.find('20260001')),two=present(await users.find('20260002'));
  const input=patch({revision:0,status:'in_progress',photosCaptured:true,uploadTimedOut:true});
  const results=await Promise.allSettled([service.update('race',input,one),service.update('race',patch({...input.patch,revision:0,photosCaptured:true,uploadTimedOut:true}),two)]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  const owner=await repo.find('race');
  assert.equal(present(db.sqlite.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='repairs.started'").get()).n,1);
  if(present(owner).assignedTo==='20260001')assert.equal((await service.update('race',input,one)).revision,present(owner).revision);
});
