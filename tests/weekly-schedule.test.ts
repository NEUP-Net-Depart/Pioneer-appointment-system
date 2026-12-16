import { present } from './helpers/present.ts';
import { modelEdges, runModel, rejectWithoutWrite } from './fixtures/workflow-seed.ts';
import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import { database, seedStaff } from './helpers/database.ts';
import { staffServices } from './fixtures/staff-services.ts';
import { userRepository } from '../src/db/users.ts';
import { staffPlatformRepository } from '../src/db/staff-platform.ts';
import { dutyDraftShift, dutyRestorePlan, mergeDutyDraft, retainPublishedShifts, updateDutyExclusions } from '../frontend/staff-react/duty-draft.ts';
import { dutyPlanningReview } from '../shared/duty.ts';
const weekStart='2026-11-02',campusId='campus-nanhu',dutyType='repair';
const coverCutoff = Date.parse(`${weekStart}T18:30:00+08:00`);
const query={weekStart,campusId,dutyType};
const request=()=>crypto.randomUUID();
beforeEach(() => mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-02T02:00:00Z') }));
afterEach(() => mock.timers.reset());
async function setup(){
 const db=database();for(const id of ['20261001','20261002','20261003'])seedStaff(db,id);seedStaff(db,'20261004','浑南');
 db.sqlite.exec("INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at) VALUES('head','member-20261001','dept-network','head','primary',1,'2026-01-01','2026-01-01')");
 for(const account of ['20261002','20261003'])db.sqlite.prepare("INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at) VALUES(?,?,'dept-hardware','member','primary',1,'2026-01-01','2026-01-01')").run(`post-${account}`,`member-${account}`);
 const users=userRepository(db),staff=staffServices(db,'00'.repeat(32));
 return {db,staff,head:present(await users.find('20261001')),one:present(await users.find('20261002')),two:present(await users.find('20261003')),outside:present(await users.find('20261004'))};
}
function shift(memberId: string,date=weekStart){return {memberId,businessDate:date,startAt:'19:00',endAt:'21:00'};}
function exchange(original: { revision: number }, target: { id: string; revision: number }, requestId = request()) {
  return { revision: original.revision, exchangeAssignmentId: target.id, exchangeRevision: target.revision, requestId };
}
test('usual availability carries without weekly confirmation; exceptions apply to one week and can be removed',async()=>{
  await availabilityModel();
 const {db,staff,one}=await setup();try{
 const windows=[{weekday:1,campusId,startAt:'19:00',endAt:'21:00'}];
 await staff.saveAvailability(one,{dutyType,weekStart:'',revision:-1,windows,requestId:request()});
 const carried=await staff.availability(one,{dutyType,weekStart});assert.equal(carried.source,'usual');assert.equal(carried.updatedThisWeek,false);assert.deepEqual(carried.effectiveWindows,windows);
 const input={dutyType,weekStart,revision:-1,windows:[{...windows[0],weekday:2}],requestId:request()};
 await Promise.all([staff.saveAvailability(one,input),staff.saveAvailability(one,input)]);
 assert.equal((await staff.availability(one,{dutyType,weekStart})).source,'exception');
 assert.deepEqual((await staff.availability(one,{dutyType,weekStart:'2026-11-09'})).effectiveWindows,windows);
 const restored=await staff.saveAvailability(one,{dutyType,weekStart,revision:0,useUsual:true,requestId:request()});
 assert.equal(restored.updatedThisWeek,false);
 assert.equal(restored.exception.revision,1);
 }finally{db.sqlite.close();}
});
test('publish without weekly questionnaires, member exchange, scoped edits and revision conflicts',async()=>{
  await rosterModel();
 const {db,staff,head,one,two,outside}=await setup();try{
 const input={...query,revision:-1,assignments:[shift(one.memberId),shift(two.memberId,'2026-11-03')],requestId:request()};
 const published=await staff.saveRosterWeek(head,input);assert.equal(published.assignments.length,2);
 await staff.saveRosterWeek(head,input);assert.equal(present(db.sqlite.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='rosters.week.published'").get()).n,1);
 await assert.rejects(staff.saveRosterWeek(head,{...input,requestId:request()}),{status:409});
 await assert.rejects(staff.saveRosterWeek(one,{...input,revision:0,requestId:request()}),{status:403});
 await assert.rejects(staff.saveRosterWeek(head,{...input,campusId:'campus-hunnan',assignments:[shift(outside.memberId)],requestId:request()}),{status:403});
 assert.equal((await staff.rosterWeek(one,query)).assignments.length,1);
 const first=published.assignments.find(row=>row.memberId===one.memberId);
 const item=(await staff.rosterMine(one,{weekStart})).items[0];
 const target=present(published.assignments.find(row=>row.memberId===two.memberId));
 const invite=await staff.requestCover(one,item.id,{...exchange(item,target),note:'已沟通'});
 await assert.rejects(staff.respondCover(one,invite.id,{revision:0,decision:'accepted',requestId:request()}),{status:403});
 const accepted={revision:0,decision:'accepted',requestId:request()};
 await Promise.all([staff.respondCover(two,invite.id,accepted),staff.respondCover(two,invite.id,accepted)]);
 assert.deepEqual((await staff.rosterMine(two,{weekStart})).items.map(row=>row.id),[item.id]);
 assert.deepEqual((await staff.rosterMine(one,{weekStart})).items.map(row=>row.id),[target.id]);
 assert.equal(present(db.sqlite.prepare('SELECT member_id FROM duty_assignments WHERE id=?').get(present(first).id)).member_id,two.memberId);
 assert.equal('leaveStatus' in present((await staff.rosterWeek(head,query)).assignments.find(row=>row.id===present(first).id)),false);
 assert.equal(present(db.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get()).n,0);
 const current=await staff.rosterWeek(head,query);
 const changes={...query,revision:current.revision,assignments:current.assignments.map((row,index: number)=>({...row,businessDate:index?'2026-11-05':'2026-11-04'})),requestId:request()};
 const results=await Promise.allSettled([staff.saveRosterWeek(head,changes),staff.saveRosterWeek(head,{...changes,requestId:request()})]);
 assert.equal(results.filter(row=>row.status==='fulfilled').length,1);
 assert.equal(present(db.sqlite.prepare('SELECT active FROM duty_assignments WHERE id=?').get(present(first).id)).active,0,'old shift IDs remain in history');
 assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{db.sqlite.close();}
});
test('confirmed cover preserves weekly slots, leaving only genuinely missing members for supplementation', async (context) => {
  const { db, staff, head, one, two } = await setup();
  context.after(() => db.sqlite.close());
  seedStaff(db, '20261005');
  db.sqlite.exec(`INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at)
    VALUES('third','member-20261005','dept-hardware','member','primary',1,'2026-01-01','2026-01-01')`);
  const third = present(await userRepository(db).find('20261005'));
  const published = await staff.saveRosterWeek(head, {
    ...query, revision: -1, assignments: [shift(one.memberId), shift(two.memberId, '2026-11-03')], requestId: request()
  });
  const first = present(published.assignments.find(row => row.memberId === one.memberId));
  const invite = await staff.requestCover(one, first.id, {
    revision: first.revision, toMemberId: two.memberId, requestId: request()
  });
  assert.deepEqual((await staff.campusWeek(head, query)).selfChanges, []);
  await staff.respondCover(two, invite.id, { revision: 0, decision: 'accepted', requestId: request() });
  const current = await staff.campusWeek(head, query);
  assert.equal(current.selfChanges.length, 1);
  const change = current.selfChanges[0];
  assert.equal(change.kind, 'cover');
  assert.equal(change.planningMemberId, one.memberId);
  assert.equal(change.memberId, two.memberId);
  const assignments = current.rosters.flatMap(row => row.assignments);
  assert.deepEqual(dutyPlanningReview({ ...current, assignments }).unassigned.map(row => row.memberId), [third.memberId]);
  const removed = assignments.filter(row => row.id !== first.id);
  const protectedDraft = await staff.rosterSuggestions(head, { ...query, assignments: removed });
  assert.equal(protectedDraft.assignments.find(row => row.id === first.id)?.memberId, two.memberId);
  const manualDraft = await staff.rosterSuggestions(head, { ...query, assignments: removed, excluded: [change] });
  assert.ok(!manualDraft.assignments.some(row => row.id === first.id));
  assert.ok(manualDraft.assignments.some(row => row.memberId === one.memberId && row.suggested));
  assert.ok(dutyPlanningReview({ ...current, assignments: removed }).unassigned.some(row => row.memberId === one.memberId));
  assert.ok(dutyPlanningReview({ ...current, assignments, paused: [weekStart] }).unassigned.some(row => row.memberId === one.memberId));
  const onlyCover = await staff.rosterSuggestions(head, { ...query, assignments: assignments.filter(row => row.id === first.id) });
  assert.deepEqual(onlyCover.assignments.filter(row => row.suggested).map(row => row.memberId), [third.memberId]);
  const suggestion = await staff.rosterSuggestions(head, { ...query, assignments, sourceVersion: current.sourceVersion });
  assert.equal(suggestion.optimization.weeklyOnce, true);
  assert.deepEqual(suggestion.unassigned, []);
  assert.deepEqual(suggestion.assignments.filter(row => row.suggested).map(row => row.memberId), [third.memberId]);
  assert.equal(suggestion.assignments.filter(row => row.memberId === two.memberId).length, 2);
  assert.equal(suggestion.assignments.some(row => row.memberId === one.memberId), false);
  const saved = await staff.publishCampusWeek(head, {
    ...query, requestId: request(), sourceVersion: current.sourceVersion,
    rosters: current.rosters.map(roster => ({ ...roster, assignments: suggestion.assignments.filter(row => row.dutyType === roster.dutyType) }))
  });
  assert.deepEqual(saved.selfChanges, current.selfChanges);
  assert.ok(!saved.warnings?.some(message => message.includes('多次值班')));
  const next = await staff.requestCover(two, first.id, {
    revision: first.revision + 1, toMemberId: third.memberId, requestId: request()
  });
  await staff.respondCover(third, next.id, { revision: 0, decision: 'accepted', requestId: request() });
  await assert.rejects(staff.rosterSuggestions(head, { ...query, sourceVersion: saved.sourceVersion, assignments }), { status: 409 });
  await assert.rejects(staff.publishCampusWeek(head, {
    ...query, requestId: request(), sourceVersion: saved.sourceVersion, rosters: saved.rosters
  }), { status: 409 });
  const latest = await staff.campusWeek(head, query);
  assert.equal(latest.selfChanges[0].planningMemberId, one.memberId);
  assert.equal(latest.selfChanges[0].previousMemberId, two.memberId);
  assert.equal(latest.selfChanges[0].memberId, third.memberId);
  assert.equal((await staff.rosterSuggestions(head, query)).assignments.length, 3);
  await assert.rejects(staff.rosterSuggestions(head, {
    ...query, selfChanges: [change], assignments: [shift(two.memberId), shift(two.memberId, '2026-11-03')].map(row => ({ ...row, dutyType }))
  }), { status: 409, message: /多个班次/ });
});

async function exchangeFixture(context: import('node:test').TestContext) {
  const { db, staff, head, one, two } = await setup();
  context.after(() => db.sqlite.close());
  const published = await staff.saveRosterWeek(head, {
    ...query, revision: -1, assignments: [shift(one.memberId), shift(two.memberId, '2026-11-03')], requestId: request()
  });
  const [first, second] = published.assignments;
  const swap = await staff.requestCover(one, first.id, exchange(first, second));
  await staff.respondCover(two, swap.id, { revision: 0, decision: 'accepted', requestId: request() });
  const current = await staff.campusWeek(head, query);
  const rows = current.rosters.flatMap(roster => roster.assignments);
  return { db, staff, head, one, two, first, second, current, rows };
}

test('confirmed exchange marks both sides and only permits a complete restoration plan', async (context) => {
  const { staff, head, one, two, first, second, current, rows } = await exchangeFixture(context);
  const changes = current.selfChanges;
  assert.equal(changes.length, 2);
  assert.ok(changes.every(change => change.kind === 'exchange'));
  const plan = dutyRestorePlan(changes[0], changes, rows, () => '');
  assert.equal(plan.issue, '');
  assert.deepEqual(new Map(plan.affected.map(item => [item.current.id, item.memberId])), new Map([[first.id, one.memberId], [second.id, two.memberId]]));
  assert.match(dutyRestorePlan(changes[0], changes, rows.slice(1), () => '').issue, /已变更或暂停/);
  assert.match(dutyRestorePlan(changes[0], changes, rows, () => '班次重叠').issue, /班次重叠/);
  const result = await staff.rosterSuggestions(head, { ...query, assignments: [] });
  assert.equal(result.assignments.length, 2);
  for (const row of rows) {
    const retained = present(result.assignments.find(item => item.id === row.id));
    assert.equal(retained.memberId, row.memberId);
    assert.equal(retained.businessDate, row.businessDate);
    assert.equal(retained.suggested, undefined);
  }
  assert.equal(result.optimization.weeklyOnce, true);
});

test('moving one exchanged duty keeps its partner fixed before and after joint publication', async (context) => {
  const { staff, head, two, current, rows } = await exchangeFixture(context);
  const [changed, partner] = rows;
  const moved = dutyDraftShift(two, { businessDate: '2026-11-04', dutyType });
  const draft = { ...query, sourceVersion: current.sourceVersion, assignments: [partner, moved], excluded: [changed] };
  const first = await staff.rosterSuggestions(head, draft);
  assert.equal(first.optimization.weeklyOnce, true);
  assert.deepEqual(first.assignments.map(row => row.id).sort(), [partner.id, moved.id].sort());
  const second = await staff.rosterSuggestions(head, { ...draft, assignments: first.assignments });
  assert.deepEqual(second.assignments, first.assignments);
  const publication = {
    ...query, sourceVersion: current.sourceVersion, requestId: request(),
    rosters: current.rosters.map(roster => ({ ...roster, assignments: roster.dutyType === dutyType ? second.assignments : [] }))
  };
  await assert.rejects(staff.publishCampusWeek(head, { ...publication, replacedAssignmentIds: [] }), { status: 409, message: /覆盖/ });
  await assert.rejects(staff.publishCampusWeek(head, {
    ...publication, rosters: publication.rosters.map(roster => ({ ...roster,
      assignments: roster.assignments.map(row => row.id === moved.id ? { ...row, source: 'auto' } : row)
    }))
  }), { status: 409, message: /覆盖/ });
  await assert.rejects(staff.publishCampusWeek(head, { ...publication, replacedAssignmentIds: [partner.id] }), { status: 409 });
  const published = await staff.publishCampusWeek(head, { ...publication, replacedAssignmentIds: [changed.id] });
  assert.equal(published.selfChanges.length, 1);
  assert.equal(published.selfChanges[0].assignmentId, partner.id);
  const saved = published.rosters.flatMap(roster => roster.assignments);
  assert.deepEqual(saved.find(row => row.id === partner.id), partner);
  assert.ok(!published.warnings?.some(message => message.includes('多次值班')));
  assert.match(dutyRestorePlan(published.selfChanges[0], published.selfChanges, saved, () => '').issue, /已变更或暂停/);
  const next = await staff.rosterSuggestions(head, query);
  assert.equal(next.assignments.length, 2);
  assert.ok(next.assignments.every(row => !row.suggested));
});

test('reassignment or pause on one side releases only the displaced exchange member', async (context) => {
  const { db, staff, head, two, current, rows } = await exchangeFixture(context);
  const [changed, partner] = rows;
  const review = dutyPlanningReview({ ...current, assignments: rows, paused: [changed.businessDate] });
  assert.deepEqual(review.unassigned.map(item => item.memberId), [two.memberId]);
  seedStaff(db, '20261005');
  db.sqlite.exec(`INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at)
    VALUES('third','member-20261005','dept-hardware','member','primary',1,'2026-01-01','2026-01-01')`);
  const third = present(await userRepository(db).find('20261005'));
  const replacement = dutyDraftShift(third, changed);
  const result = await staff.rosterSuggestions(head, { ...query, assignments: [partner, replacement], excluded: [changed] });
  assert.deepEqual(result.assignments.filter(row => row.suggested).map(row => row.memberId), [two.memberId]);
  assert.ok(!result.assignments.some(row => row.memberId === two.memberId && row.businessDate === changed.businessDate));
  assert.ok(result.assignments.some(row => row.id === partner.id && row.memberId === partner.memberId));
  assert.ok(result.assignments.some(row => row.id === replacement.id && row.memberId === third.memberId));
});

test('a later exchange carries the original cover obligation even after its partner is archived', async (context) => {
  const { db, staff, head, one, two } = await setup();
  context.after(() => db.sqlite.close());
  seedStaff(db, '20261005');
  db.sqlite.exec(`INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at)
    VALUES('third','member-20261005','dept-hardware','member','primary',1,'2026-01-01','2026-01-01')`);
  const third = present(await userRepository(db).find('20261005'));
  const published = await staff.saveRosterWeek(head, {
    ...query, revision: -1, assignments: [shift(one.memberId), shift(third.memberId, '2026-11-03')], requestId: request()
  });
  const [first, second] = published.assignments;
  const invite = await staff.requestCover(one, first.id, { revision: first.revision, toMemberId: two.memberId, requestId: request() });
  await staff.respondCover(two, invite.id, { revision: 0, decision: 'accepted', requestId: request() });
  const swap = await staff.requestCover(two, first.id, exchange({ revision: first.revision + 1 }, second));
  await staff.respondCover(third, swap.id, { revision: 0, decision: 'accepted', requestId: request() });
  const current = await staff.campusWeek(head, query);
  assert.equal(current.selfChanges.find(row => row.assignmentId === second.id)?.planningMemberId, one.memberId);
  const partner = present(current.rosters.flatMap(row => row.assignments).find(row => row.id === second.id));
  const moved = dutyDraftShift(third, { businessDate: '2026-11-04', dutyType });
  const updated = await staff.publishCampusWeek(head, {
    ...query, requestId: request(), sourceVersion: current.sourceVersion, replacedAssignmentIds: [first.id],
    rosters: current.rosters.map(row => ({ ...row, assignments: row.dutyType === dutyType ? [partner, moved] : [] }))
  });
  assert.equal(updated.selfChanges[0].planningMemberId, one.memberId);
  assert.equal(updated.selfChanges[0].memberId, two.memberId);
  const result = await staff.rosterSuggestions(head, query);
  assert.deepEqual(result.unassigned, []);
  assert.equal(result.assignments.length, 2);
});

test('keeping a local move after an exchange conflict prevents supplementation from undoing it', async (context) => {
  const { staff, head, first, second, two, rows, current } = await exchangeFixture(context);
  const moved = dutyDraftShift(two, { businessDate: '2026-11-04', dutyType });
  const merged = mergeDutyDraft([first, second], [first, moved], rows, true);
  const conflict = present(merged.conflicts.find(item => item.memberId === two.memberId));
  const originalExclusions = updateDutyExclusions([], [second], [moved]);
  const excluded = updateDutyExclusions(originalExclusions, conflict.remote, conflict.local);
  const assignments = [...merged.rows.filter(row => row.memberId !== two.memberId), ...conflict.local];
  const result = await staff.rosterSuggestions(head, { ...query, sourceVersion: current.sourceVersion, assignments, excluded });
  assert.deepEqual(result.assignments.map(row => row.id).sort(), [moved.id, second.id].sort());
  assert.deepEqual(result.assignments.filter(row => row.memberId === two.memberId).map(row => row.businessDate), [moved.businessDate]);
});

test('refresh discards stale automatic suggestions and retains manual edits and accepted identities', async (context) => {
  const { rows, one, two, current } = await exchangeFixture(context);
  const manual = dutyDraftShift({ memberId: 'other', name: 'other' }, { businessDate: '2026-11-05', dutyType });
  const automatic = { ...dutyDraftShift(two, { businessDate: '2026-11-04', dutyType }), suggested: true };
  const merged = mergeDutyDraft([], [manual, automatic], rows, true);
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.rows, [manual, ...rows]);
  const recreated = dutyDraftShift(one, rows[1]);
  assert.deepEqual(retainPublishedShifts(rows, [recreated]), [rows[1]]);
  const stale = [{ ...rows[0], memberId: one.memberId }, rows[1]];
  assert.match(dutyRestorePlan(current.selfChanges[0], current.selfChanges, stale, () => '').issue, /已变更/);
});

test('request IDs bind the assignment and conflicting exchanges cannot replace a pending invitation',async()=>{
 const {db,staff,head,one,two}=await setup();try{
 const published=await staff.saveRosterWeek(head,{...query,revision:-1,assignments:[shift(one.memberId),shift(one.memberId,'2026-11-03'),shift(two.memberId),shift(two.memberId,'2026-11-04')],requestId:request()});
 const mine=published.assignments.filter(row=>row.memberId===one.memberId);
 const targets=published.assignments.filter(row=>row.memberId===two.memberId);
 const input=exchange(mine[0],targets[0]);
 assert.deepEqual((await staff.coverCandidates(one,mine[0].id,true)).exchanges?.map(row=>row.id),[targets[0].id]);
 await rejectWithoutWrite(db,()=>staff.requestCover(one,mine[0].id,exchange(mine[0],targets[1])),{status:409});
 await rejectWithoutWrite(db,()=>staff.requestCover(one,mine[1].id,exchange(mine[1],targets[0])),{status:409});
 const invite=await staff.requestCover(one,mine[0].id,input);
 await assert.rejects(staff.requestCover(one,mine[1].id,input),{status:409});
 await rejectWithoutWrite(db,()=>staff.requestCover(two,targets[0].id,exchange(targets[0],mine[0])),{status:409});
 const second=await staff.requestCover(one,mine[1].id,exchange(mine[1],targets[1]));
 assert.equal((await staffPlatformRepository(db).pendingCoverDates(two.memberId)).length,2);
 await staff.respondCover(two,invite.id,{revision:0,decision:'accepted',requestId:request()});
 assert.equal((await staffPlatformRepository(db).pendingCoverDates(two.memberId)).length,1);
 await staff.respondCover(two,second.id,{revision:0,decision:'accepted',requestId:request()});
 assert.deepEqual((await staff.rosterMine(one,{weekStart})).items.map(row=>row.id),targets.map(row=>row.id));
 }finally{db.sqlite.close();}
});

test('republishing a changed shift cancels the pending invitation and prevents stale acceptance', async () => {
 const {db,staff,head,one,two}=await setup();try{
 const published=await staff.saveRosterWeek(head,{...query,revision:-1,assignments:[shift(one.memberId),shift(two.memberId,'2026-11-04')],requestId:request()});
 const [original,target]=published.assignments;
 const invite=await staff.requestCover(one,original.id,exchange(original,target));
 await staff.saveRosterWeek(head,{...query,revision:published.revision,assignments:[original,shift(two.memberId,'2026-11-05')],requestId:request()});
 const received=(await staff.covers(two)).items.find(item=>item.id===invite.id);
 assert.equal(present(received).status,'cancelled');
 assert.equal(present(received).canRespond,false);
 await assert.rejects(staff.respondCover(two,invite.id,{revision:0,decision:'accepted',requestId:request()}),{status:409});
 assert.equal((await staff.rosterMine(two,{weekStart})).items[0].businessDate,'2026-11-05');
 assert.equal((await staff.rosterMine(one,{weekStart})).items[0].businessDate,weekStart);
 assert.equal(present(db.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get()).n,0);
 }finally{db.sqlite.close();}
});

test('cover agreement immediately updates the published roster without republishing and remains retryable after the deadline', async () => {
 const {db,staff,head,one,two}=await setup();try{
 const published=await staff.saveRosterWeek(head,{...query,revision:-1,assignments:[shift(one.memberId),shift(two.memberId,'2026-11-04')],requestId:request()});
 const [original,target]=published.assignments;
 mock.timers.setTime(coverCutoff - 1000);
 const input=exchange(original,target);
 const requests=await Promise.allSettled([staff.requestCover(one,original.id,input),staff.requestCover(two,target.id,exchange(target,original))]);
 const winner=present(requests.find(row=>row.status==='fulfilled'));
 assert.equal(requests.filter(row=>row.status==='fulfilled').length,1);
 const invite=winner.value;
 const recipient=requests[0].status==='fulfilled'?two:one;
 const retry=()=>requests[0].status==='fulfilled'?staff.requestCover(one,original.id,input):Promise.resolve(invite);
 const accepted={revision:0,decision:'accepted',requestId:request()};
 const decisions=await Promise.allSettled([staff.respondCover(recipient,invite.id,accepted),staff.respondCover(recipient,invite.id,{...accepted,requestId:request()})]);
 assert.equal(decisions.filter(row=>row.status==='fulfilled').length,1);
 const current=await staff.rosterWeek(head,query);
 assert.equal(current.publishedAt,published.publishedAt);
 assert.equal(current.revision,published.revision+1);
 assert.equal(current.assignments[0].id,original.id);
 assert.equal(current.assignments[0].memberId,two.memberId);
 assert.equal((await staff.rosterMine(one,{weekStart})).items[0].id,target.id);
 assert.equal((await staff.rosterMine(two,{weekStart})).items[0].id,original.id);
 assert.equal(present(db.sqlite.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='rosters.week.published'").get()).n,1);
 mock.timers.setTime(coverCutoff);
 assert.deepEqual(await retry(),invite);
 if(decisions[0].status==='fulfilled') assert.deepEqual(await staff.respondCover(recipient,invite.id,accepted),{status:'accepted'});
 }finally{db.sqlite.close();}
});

test('Shanghai 18:30 expires same-day cover invitations and blocks changes to the roster', async (t) => {
  const { db, staff, head, one, two } = await setup();
  t.after(() => db.sqlite.close());
  const monday = '2026-12-07';
  const tuesday = '2026-12-08';
  const cutoff = Date.parse(`${monday}T18:30:00+08:00`);
  mock.timers.setTime(cutoff - 1000);
  const published = await staff.saveRosterWeek(head, {
    ...query,
    weekStart: monday,
    revision: -1,
    assignments: [shift(one.memberId, monday), shift(two.memberId, tuesday)],
    requestId: request()
  });
  const [original, target] = published.assignments;
  const requestCover = () => staff.requestCover(one, original.id, exchange(original, target));
  const repository = staffPlatformRepository(db);
  assert.equal((await staff.rosterMine(one, { weekStart: monday })).items[0].canRequestCover, true);
  const candidates = await staff.coverCandidates(one, original.id, true);
  assert.deepEqual(candidates.exchanges?.map(item => item.id), [target.id]);
  const invite = await requestCover();
  assert.equal((await staff.covers(two)).items[0].canRespond, true);
  assert.deepEqual(await repository.pendingCoverDates(two.memberId), [monday]);

  mock.timers.setTime(cutoff);
  const expired = { status: 409, message: /18:30/ };
  assert.equal((await staff.rosterMine(one, { weekStart: monday })).items[0].canRequestCover, false);
  await rejectWithoutWrite(db, requestCover, expired);
  await assert.rejects(staff.coverCandidates(one, original.id, true), expired);
  await assert.rejects(staff.coverCandidates(one, original.id), expired);
  await rejectWithoutWrite(db, () => staff.requestCover(one, original.id, {
    revision: original.revision, toMemberId: two.memberId, requestId: request()
  }), expired);
  await rejectWithoutWrite(
    db,
    () => staff.respondCover(two, invite.id, { revision: 0, decision: 'accepted', requestId: request() }),
    expired
  );
  const [expiredInvite] = (await staff.covers(two)).items;
  assert.equal(expiredInvite.status, 'expired');
  assert.equal(expiredInvite.canRespond, false);
  assert.deepEqual(await repository.pendingCoverDates(two.memberId), []);
  mock.timers.setTime(Date.parse(`${tuesday}T10:00:00+08:00`));
  assert.deepEqual((await staff.coverCandidates(two, target.id, true)).exchanges, []);
  await rejectWithoutWrite(db, () => staff.requestCover(two, target.id, exchange(target, original)), expired);
});

test('expired legacy exchanges do not block a new cover for the later shift', async () => {
 const {db,staff,head,one,two}=await setup();try{
 seedStaff(db,'20261005');
 db.sqlite.exec("INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at) VALUES('third-exchange','member-20261005','dept-hardware','member','exchange',0,'2026-01-01','2026-01-01')");
 const third=present(await userRepository(db).find('20261005'));
 const published=await staff.saveRosterWeek(head,{...query,revision:-1,assignments:[shift(one.memberId,'2026-11-05'),shift(two.memberId),shift(third.memberId,'2026-11-04')],requestId:request()});
 const original=published.assignments.find(row=>row.memberId===one.memberId);
 const other=published.assignments.find(row=>row.memberId===two.memberId);
 db.sqlite.prepare("INSERT INTO roster_covers(id,assignment_id,exchange_assignment_id,from_member_id,to_member_id,assignment_revision,exchange_revision,status,created_at) VALUES('swap',?,?,?,?,?,?,'pending','2026-11-01')")
  .run(present(original).id,present(other).id,one.memberId,two.memberId,present(original).revision,present(other).revision);
 const target=present(published.assignments.find(row=>row.memberId===third.memberId));
 const replacement=()=>staff.requestCover(one,present(original).id,exchange(present(original),target));
 mock.timers.setTime(coverCutoff - 1);
 await rejectWithoutWrite(db,replacement,{status:409});
 mock.timers.setTime(coverCutoff);
 await rejectWithoutWrite(db,()=>staff.respondCover(two,'swap',{revision:0,decision:'accepted',requestId:request()}),{status:409});
 assert.equal((await staff.covers(two)).items[0].status,'expired');
 assert.deepEqual(await staffPlatformRepository(db).pendingCoverDates(two.memberId),[]);
 const invite=await replacement();
 assert.equal(present(db.sqlite.prepare("SELECT status FROM roster_covers WHERE id='swap'").get()).status,'pending');
 await staff.respondCover(third,invite.id,{revision:0,decision:'accepted',requestId:request()});
 assert.equal(present(db.sqlite.prepare('SELECT member_id FROM duty_assignments WHERE id=?').get(present(original).id)).member_id,third.memberId);
 }finally{db.sqlite.close();}
});

test('one-way invitations remain valid and reserve their assignment against an exchange', async (t) => {
  const { db, staff, head, one, two } = await setup();
  t.after(() => db.sqlite.close());
  const [original, target] = (await staff.saveRosterWeek(head, {
    ...query, revision: -1, assignments: [shift(one.memberId), shift(two.memberId, '2026-11-03')], requestId: request()
  })).assignments;
  const insert = db.sqlite.prepare(`INSERT INTO roster_covers(id,assignment_id,from_member_id,to_member_id,assignment_revision,status,created_at)
    VALUES(?,?,?,?,?,?,'2026-11-02')`);
  insert.run('old-pending', original.id, one.memberId, two.memberId, original.revision, 'pending');
  insert.run('old-accepted', original.id, one.memberId, two.memberId, original.revision, 'accepted');
  const history = (await staff.covers(two)).items;
  assert.equal(present(history.find(row => row.id === 'old-pending')).status, 'pending');
  assert.equal(present(history.find(row => row.id === 'old-accepted')).status, 'accepted');
  assert.deepEqual(await staffPlatformRepository(db).pendingCoverDates(two.memberId), [original.businessDate]);
  const pending = { status: 409, code: 'DUTY_COVER_PENDING' };
  await assert.rejects(staff.coverCandidates(one, original.id, true), pending);
  await rejectWithoutWrite(db, () => staff.requestCover(one, original.id, exchange(original, target)), pending);
  await rejectWithoutWrite(db, () => staff.requestCover(one, original.id, {
    revision: original.revision, toMemberId: two.memberId, requestId: request()
  }), pending);
  const future = (await staff.saveRosterWeek(head, {
    ...query, weekStart: '2026-11-09', revision: -1, assignments: [shift(two.memberId, '2026-11-09')], requestId: request()
  })).assignments[0];
  await rejectWithoutWrite(db, () => staff.requestCover(one, original.id, exchange(original, future)), { status: 409 });
  await staff.respondCover(two, 'old-pending', { revision: 0, decision: 'accepted', requestId: request() });
  assert.equal((await staff.rosterMine(one, { weekStart })).items.length, 0);
  assert.equal((await staff.rosterMine(two, { weekStart })).items.length, 2);
});

test('a qualified person without a shift can accept a takeover through the old contract', async (t) => {
  const { db, staff, head, one, two } = await setup();
  t.after(() => db.sqlite.close());
  const [original] = (await staff.saveRosterWeek(head, {
    ...query, revision: -1, assignments: [shift(one.memberId)], requestId: request()
  })).assignments;
  assert.equal((await staff.rosterMine(two, { weekStart })).items.length, 0);
  const candidates = await staff.coverCandidates(one, original.id, true);
  assert.ok(candidates.items.some(row => row.memberId === two.memberId));
  assert.deepEqual(candidates.exchanges, []);
  const invite = () => staff.requestCover(one, original.id, {
    revision: original.revision, toMemberId: two.memberId, requestId: request()
  });
  db.sqlite.prepare("UPDATE member_department_memberships SET department_id='dept-office' WHERE member_id=?").run(two.memberId);
  assert.ok(!(await staff.coverCandidates(one, original.id)).items.some(row => row.memberId === two.memberId));
  await rejectWithoutWrite(db, invite, { status: 409 });
  const exchangePost = db.sqlite.prepare(`INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at)
    VALUES('takeover-exchange',?,'dept-hardware','member','exchange',0,'2026-01-01','2026-01-01')`);
  exchangePost.run(two.memberId);
  assert.ok((await staff.coverCandidates(one, original.id)).items.some(row => row.memberId === two.memberId));
  const firstInvite = await invite();
  db.sqlite.exec("DELETE FROM member_department_memberships WHERE id='takeover-exchange'");
  const [unqualified] = (await staff.covers(two)).items;
  assert.equal(unqualified.status, 'invalidated');
  assert.deepEqual(await staffPlatformRepository(db).pendingCoverDates(two.memberId), []);
  await rejectWithoutWrite(db, () => staff.respondCover(two, firstInvite.id, {
    revision: 0, decision: 'accepted', requestId: request()
  }), { status: 409 });
  await staff.respondCover(one, firstInvite.id, { revision: 0, decision: 'cancelled', requestId: request() });
  exchangePost.run(two.memberId);
  await staff.respondCover(two, (await invite()).id, { revision: 0, decision: 'accepted', requestId: request() });
  assert.equal((await staff.rosterMine(two, { weekStart })).items[0].id, original.id);
});

test('a replacement invitation cannot revive a paused invitation when service resumes', async (t) => {
  const { db, staff, head, one, two } = await setup();
  t.after(() => db.sqlite.close());
  const pauseDay = '2026-11-03';
  const [original, paused, available] = (await staff.saveRosterWeek(head, {
    ...query, revision: -1, assignments: [shift(one.memberId), shift(two.memberId, pauseDay), shift(two.memberId, '2026-11-04')], requestId: request()
  })).assignments;
  const first = await staff.requestCover(one, original.id, exchange(original, paused));
  db.sqlite.prepare(`INSERT INTO service_day_overrides(business_date,campus_id,paused,reason,revision,updated_at)
    VALUES(?,?,1,'暂停',0,?)`).run(pauseDay, campusId, pauseDay);
  assert.deepEqual((await staff.coverCandidates(one, original.id, true)).exchanges?.map(row => row.id), [available.id]);
  const second = await staff.requestCover(one, original.id, exchange(original, available));
  db.sqlite.prepare('UPDATE service_day_overrides SET paused=0 WHERE business_date=? AND campus_id=?').run(pauseDay, campusId);
  assert.deepEqual((await staff.covers(two)).items.filter(row => row.canRespond).map(row => row.id), [second.id]);
  await rejectWithoutWrite(db, () => staff.respondCover(two, first.id, {
    revision: 0, decision: 'accepted', requestId: request()
  }), { status: 409 });
});

test('a successful exchange removes another invitation whose resulting shifts now overlap', async (t) => {
  const { db, staff, head, one, two } = await setup();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20261005');
  db.sqlite.exec(`INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at)
    VALUES('third','member-20261005','dept-hardware','member','primary',1,'2026-01-01','2026-01-01')`);
  const third = present(await userRepository(db).find('20261005'));
  const targetDay = '2026-11-04';
  const roster = await staff.saveRosterWeek(head, {
    ...query, revision: -1, requestId: request(),
    assignments: [shift(one.memberId), shift(one.memberId, '2026-11-03'), shift(two.memberId, targetDay), shift(third.memberId, targetDay)]
  });
  const [first, second] = roster.assignments.filter(row => row.memberId === one.memberId);
  const firstTarget = present(roster.assignments.find(row => row.memberId === two.memberId));
  const secondTarget = present(roster.assignments.find(row => row.memberId === third.memberId));
  const firstInvitation = await staff.requestCover(one, first.id, exchange(first, firstTarget));
  const secondInvitation = await staff.requestCover(one, second.id, exchange(second, secondTarget));
  const response = () => ({ revision: 0, decision: 'accepted', requestId: request() });
  await staff.respondCover(two, firstInvitation.id, response());
  const [invitation] = (await staff.covers(third)).items;
  assert.equal(invitation.status, 'invalidated');
  assert.equal(invitation.canRespond, false);
  assert.deepEqual(await staffPlatformRepository(db).pendingCoverDates(third.memberId), []);
  await rejectWithoutWrite(db, () => staff.respondCover(third, secondInvitation.id, response()), { status: 409 });
});

test('only the acting member’s pending requests block sending or accepting an exchange', async (t) => {
  const { db, staff, head, one, two } = await setup();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20261005');
  db.sqlite.exec(`INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at)
    VALUES('third','member-20261005','dept-hardware','member','primary',1,'2026-01-01','2026-01-01')`);
  const third = present(await userRepository(db).find('20261005'));
  const [first, second, thirdShift, unrelated] = (await staff.saveRosterWeek(head, {
    ...query, revision: -1, requestId: request(), assignments: [
      shift(one.memberId), shift(two.memberId, '2026-11-03'),
      shift(third.memberId, '2026-11-04'), shift(two.memberId, '2026-11-05')
    ]
  })).assignments;
  const response = (decision: string) => ({ revision: 0, decision, requestId: request() });
  const outgoing = await staff.requestCover(two, second.id, exchange(second, thirdShift));
  const candidates = await staff.coverCandidates(one, first.id, true);
  assert.ok(candidates.exchanges?.some(row => row.id === second.id));
  const incoming = await staff.requestCover(one, first.id, exchange(first, second));
  const incomingBlock = { status: 409, code: 'DUTY_COVER_INCOMING' };
  await assert.rejects(staff.coverCandidates(two, unrelated.id, true), incomingBlock);
  await rejectWithoutWrite(db, () => staff.requestCover(two, unrelated.id, exchange(unrelated, thirdShift)), incomingBlock);
  await rejectWithoutWrite(db, () => staff.respondCover(two, incoming.id, response('accepted')), {
    status: 409, code: 'DUTY_COVER_OUTGOING'
  });
  await staff.respondCover(two, outgoing.id, response('cancelled'));
  const competing = await staff.requestCover(third, thirdShift.id, exchange(thirdShift, second));
  assert.equal((await staff.covers(two)).items.filter(row => row.canRespond).length, 2);
  const outcomes = await Promise.allSettled([
    staff.respondCover(two, incoming.id, response('accepted')),
    staff.respondCover(two, competing.id, response('accepted'))
  ]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  const received = (await staff.covers(two)).items.filter(row => row.isRecipient);
  assert.deepEqual(received.map(row => row.status).sort(), ['accepted', 'invalidated']);
  assert.deepEqual(await staffPlatformRepository(db).pendingCoverDates(two.memberId), []);
  assert.equal((await staff.rosterMine(two, { weekStart })).items.length, 2);
  await staff.coverCandidates(two, unrelated.id, true);
});

test('accepting a takeover cannot make the recipient’s outgoing exchange overlap', async (t) => {
  const { db, staff, head, one, two } = await setup();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20261005');
  db.sqlite.exec(`INSERT INTO member_department_memberships(id,member_id,department_id,position_code,assignment_type,is_primary,effective_from,created_at)
    VALUES('third','member-20261005','dept-hardware','member','primary',1,'2026-01-01','2026-01-01')`);
  const third = present(await userRepository(db).find('20261005'));
  const sharedDate = '2026-11-04';
  const { assignments } = await staff.saveRosterWeek(head, {
    ...query, revision: -1, requestId: request(), assignments: [
      shift(one.memberId), shift(one.memberId, sharedDate),
      shift(two.memberId, '2026-11-03'), shift(third.memberId, sharedDate)
    ]
  });
  const unrelated = present(assignments.find(row => row.memberId === one.memberId && row.businessDate === weekStart));
  const overlapping = present(assignments.find(row => row.memberId === one.memberId && row.businessDate === sharedDate));
  const original = present(assignments.find(row => row.memberId === two.memberId));
  const target = present(assignments.find(row => row.memberId === third.memberId));
  const outgoing = await staff.requestCover(two, original.id, exchange(original, target));
  const takeover = (item: typeof unrelated) => staff.requestCover(one, item.id, {
    revision: item.revision, toMemberId: two.memberId, requestId: request()
  });
  const allowed = await takeover(unrelated);
  const blocked = await takeover(overlapping);
  const response = (decision: string) => ({ revision: 0, decision, requestId: request() });
  await staff.respondCover(two, allowed.id, response('accepted'));
  await rejectWithoutWrite(db, () => staff.respondCover(two, blocked.id, response('accepted')), {
    status: 409, code: 'DUTY_COVER_OUTGOING'
  });
  await staff.respondCover(two, outgoing.id, response('cancelled'));
  await staff.respondCover(two, blocked.id, response('accepted'));
  assert.deepEqual((await staff.rosterMine(two, { weekStart })).items.map(row => row.id), [
    unrelated.id, original.id, overlapping.id
  ]);
});

test('simultaneous withdrawal and confirmation can only apply one decision', async (t) => {
  const { db, staff, head, one, two } = await setup();
  t.after(() => db.sqlite.close());
  const [original, target] = (await staff.saveRosterWeek(head, {
    ...query, revision: -1, requestId: request(), assignments: [
      shift(one.memberId), shift(two.memberId, '2026-11-03')
    ]
  })).assignments;
  const invitation = await staff.requestCover(one, original.id, exchange(original, target));
  const outcomes = await Promise.allSettled([
    staff.respondCover(one, invitation.id, { revision: 0, decision: 'cancelled', requestId: request() }),
    staff.respondCover(two, invitation.id, { revision: 0, decision: 'accepted', requestId: request() })
  ]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  const [result] = (await staff.covers(two)).items;
  assert.equal(result.status, outcomes[0].status === 'fulfilled' ? 'cancelled' : 'accepted');
  const exchanged = result.status === 'accepted';
  const roster = await staff.rosterWeek(head, query);
  assert.deepEqual(roster.assignments.map(row => [row.id, row.memberId, row.revision]), [
    [original.id, exchanged ? two.memberId : one.memberId, exchanged ? 1 : 0],
    [target.id, exchanged ? one.memberId : two.memberId, exchanged ? 1 : 0]
  ]);
  assert.equal(roster.revision, exchanged ? 1 : 0);
});

async function availabilityModel() {
  const windows = [{ weekday: 1, campusId, startAt: '19:00', endAt: '21:00' }];
  const save = async (r: Awaited<ReturnType<typeof setup>>, useUsual: boolean) => {
    const current = await r.staff.availability(r.one, { dutyType, weekStart });
    await r.staff.saveAvailability(r.one, {
      dutyType,
      weekStart,
      revision: current.exception?.revision ?? -1,
      windows: [{ ...windows[0], weekday: 2 }],
      useUsual,
      requestId: request()
    });
  };
  await runModel({
    name: 'availability',
    initial: 'usual',
    edges: [
      { from: 'usual', to: 'exception', event: 'OVERRIDE', run: (r) => save(r, false) },
      { from: 'exception', to: 'usual', event: 'RESTORE', run: (r) => save(r, true) }
    ],
    setup: async () => {
      const r = await setup();
      await r.staff.saveAvailability(r.one, {
        dutyType,
        weekStart: '',
        revision: -1,
        windows,
        requestId: request()
      });
      return { ...r, dispose: () => r.db.sqlite.close() };
    },
    observe: async (r, state: string) => {
      const result = await r.staff.availability(r.one, { dutyType, weekStart });
      assert.equal(result.source, state);
      assert.deepEqual(result.effectiveWindows, state === 'usual' ? windows : [{ ...windows[0], weekday: 2 }]);
      assert.deepEqual(
        (await r.staff.availability(r.one, { dutyType, weekStart: '2026-11-09' })).effectiveWindows,
        windows
      );
    }
  });
}
type RosterFixture = Awaited<ReturnType<typeof setup>>;
type RosterModel = RosterFixture & {
  input?: Parameters<RosterFixture['staff']['saveRosterWeek']>[1];
  invite?: Awaited<ReturnType<RosterFixture['staff']['requestCover']>>;
  oldId?: string;
  dispose(): void;
};

async function rosterModel() {
  const assignment = async (r: RosterModel) => (await r.staff.rosterWeek(r.head, query)).assignments[0];
  const invite = async (r: RosterModel) => {
    const a = await assignment(r);
    const target = present((await r.staff.rosterMine(r.two, { weekStart })).items[0]);
    r.invite = await r.staff.requestCover(r.one, a.id, exchange(a, target));
  };
  const response = (r: RosterModel, decision: string, actor = r.two) =>
    r.staff.respondCover(actor, present(r.invite).id, { revision: 0, decision, requestId: request() });
  const edges = modelEdges<RosterModel>([
    [
      'empty',
      'published',
      'PUBLISH',
      async (r) => {
        r.input = {
          ...query,
          revision: -1,
          assignments: [shift(r.one.memberId), shift(r.two.memberId, '2026-11-03')],
          requestId: request()
        };
        await r.staff.saveRosterWeek(r.head, r.input);
      }
    ],
    [
      'published',
      'published',
      'REPLAY',
      async (r) => {
        const before = present(r.db.sqlite.prepare('SELECT COUNT(*) n FROM audit_events').get()).n;
        await r.staff.saveRosterWeek(r.head, present(r.input));
        assert.equal(present(r.db.sqlite.prepare('SELECT COUNT(*) n FROM audit_events').get()).n, before);
      }
    ],
    [
      'published',
      'published',
      'REJECT_STALE',
      (r) =>
        rejectWithoutWrite(
          r.db,
          () => r.staff.saveRosterWeek(r.head, { ...present(r.input), requestId: request() }),
          { status: 409 }
        )
    ],
    [
      'published',
      'published',
      'REJECT_MEMBER',
      (r) =>
        rejectWithoutWrite(
          r.db,
          () => r.staff.saveRosterWeek(r.one, { ...present(r.input), revision: 0, requestId: request() }),
          { status: 403 }
        )
    ],
    ['published', 'pending', 'INVITE', invite],
    [
      'pending',
      'pending',
      'REJECT_SENDER_ACCEPT',
      (r) => rejectWithoutWrite(r.db, () => response(r, 'accepted', r.one), { status: 403 })
    ],
    ['pending', 'accepted', 'ACCEPT', (r) => response(r, 'accepted')],
    ['pending', 'declined', 'DECLINE', (r) => response(r, 'declined')],
    ['pending', 'cancelled', 'CANCEL', (r) => response(r, 'cancelled', r.one)],
    ...['accepted', 'declined', 'cancelled'].map<[string, string, string, (r: RosterModel) => unknown]>((state) => [
      state,
      state,
      'REJECT_SECOND_DECISION',
      (r) => rejectWithoutWrite(r.db, () => response(r, 'accepted'), { status: 409 })
    ]),
    [
      'accepted',
      'republished',
      'REPUBLISH',
      async (r) => {
        const current = await r.staff.rosterWeek(r.head, query);
        r.oldId = current.assignments[0].id;
        await r.staff.saveRosterWeek(r.head, {
          ...query,
          revision: current.revision,
          assignments: [shift(r.two.memberId, '2026-11-03')],
          requestId: request()
        });
      }
    ]
  ]);
  await runModel<RosterModel>({
    name: 'roster-cover',
    initial: 'empty',
    edges,
    setup: async () => {
      const r = await setup();
      return { ...r, dispose: () => r.db.sqlite.close() };
    },
    observe: async (r, state: string) => {
      const roster = await r.staff.rosterWeek(r.head, query);
      assert.equal(roster.assignments.length, state === 'empty' ? 0 : state === 'republished' ? 1 : 2);
      if (state !== 'empty') {
        const a = roster.assignments[0];
        assert.equal(
          a.memberId,
          ['accepted', 'republished'].includes(state) ? r.two.memberId : r.one.memberId
        );
        assert.equal('leaveStatus' in a, false);
      }
      if (['pending', 'accepted', 'declined', 'cancelled'].includes(state))
        assert.equal(
          present(r.db.sqlite.prepare('SELECT status FROM roster_covers WHERE id=?').get(present(r.invite).id))
            .status,
          state
        );
      if (state === 'republished')
        assert.equal(
          present(r.db.sqlite.prepare('SELECT active FROM duty_assignments WHERE id=?').get(present(r.oldId))).active,
          0
        );
      assert.equal(present(r.db.sqlite.prepare('SELECT COUNT(*) n FROM attendance_records').get()).n, 0);
      assert.deepEqual(r.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    }
  });
}
