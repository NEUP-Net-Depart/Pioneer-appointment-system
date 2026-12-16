import { present } from './helpers/present.ts';
import { modelEdges, runModel, rejectWithoutWrite } from './fixtures/workflow-seed.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { database, seedStaff } from './helpers/database.ts';
import { staffPlatformRepository } from '../src/db/staff-platform.ts';
import { staffServices } from './fixtures/staff-services.ts';
import { userRepository } from '../src/db/users.ts';
import { activationRepository } from '../src/db/activation.ts';
import { activationService } from '../src/services/activation.ts';

function fixture(t: import('node:test').TestContext, managed = false) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-10T02:00:00Z') });
  const db = database();
  if (!managed) t.after(() => db.sqlite.close());
  seedStaff(db, '20261001');
  seedStaff(db, '20261002');
  db.sqlite.exec(
    "INSERT INTO member_department_memberships(id,member_id,department_id,assignment_type,is_primary,position_code,effective_from,created_at) VALUES('leader','member-20261001','dept-office','primary',1,'head','2026-01-01','2026-01-01'),('worker','member-20261002','dept-office','primary',1,'member','2026-01-01','2026-01-01');"
  );
  const repository = staffPlatformRepository(db);
  const staff = staffServices(db, '00'.repeat(32));
  const users = userRepository(db);
  const activation = activationService(activationRepository(db), users, staff, repository);
  return { db, staff, users, activation };
}

test('activation reviewers need a current leadership appointment', async (t) => {
  const { db, users, activation } = fixture(t);
  const input = { ids: [crypto.randomUUID()], status: 'approved', identityVerified: true };
  await assert.rejects(activation.review(input, present(await users.find('20261002'))), { status: 403 });
  db.sqlite.exec(
    "UPDATE member_department_memberships SET effective_to='2026-11-10' WHERE id='leader'"
  );
  await assert.rejects(activation.review(input, present(await users.find('20261001'))), { status: 403 });
});

test('activation lists apply scope and search before paging equal timestamps', async (t) => {
  const { db, users, activation } = fixture(t);
  const actor = present(await users.find('20261001'));
  db.sqlite.exec(`WITH RECURSIVE seq(value) AS (SELECT 1 UNION ALL SELECT value+1 FROM seq WHERE value<105)
    INSERT INTO staff_whitelist(student_id,expected_name,expected_role,created_by,created_at)
    SELECT printf('%08d',20266000+value),'同名','technician','20261001','2026-11-01' FROM seq;
    INSERT INTO whitelist_campus_grants(student_id,campus)
    SELECT student_id,'南湖' FROM staff_whitelist;
    INSERT INTO whitelist_campus_grants VALUES('20266105','浑南');
    INSERT INTO activation_requests(id,student_id,name,home_campus,contact,password_hash,receipt_hash,status,created_at,reviewed_by,reviewed_at)
    SELECT 'request-'||student_id,student_id,expected_name,'南湖','','unused',printf('%064d',student_id),
      CASE WHEN student_id<'20266003' THEN 'pending' ELSE 'rejected' END,'2026-11-01',
      CASE WHEN student_id>='20266003' THEN '20261001' END,CASE WHEN student_id>='20266003' THEN '2026-11-02' END
    FROM staff_whitelist;`);
  const first = await activation.requests(actor, { view: 'history' });
  const second = await activation.requests(actor, { view: 'history', cursor: present(first.nextCursor) });
  const last = await activation.requests(actor, { view: 'history', cursor: present(second.nextCursor) });
  const allIds = [...first.items, ...second.items, ...last.items].map((item) => item.studentId);
  assert.deepEqual(allIds, Array.from({ length: 102 }, (_, index) => String(20266104 - index)));
  assert.equal(last.nextCursor, null);
  assert.deepEqual((await activation.requests(actor)).items.map((item) => item.studentId), ['20266002', '20266001']);
  assert.equal((await activation.requests(actor, { view: 'history', q: '6003' })).items[0]?.studentId, '20266003');
  assert.equal((await activation.requests(actor, { studentId: '20266002' })).items.length, 1);
  assert.equal((await activation.whitelist(actor, { q: '20266105' })).items.length, 0);
  await assert.rejects(activation.requests(actor, { cursor: '%broken' }), { status: 400 });
});

test('default activation uses the home campus, preserves revocations and scopes legacy qualifications', async (t) => {
  await activationModel(t);
  const { db, staff, users, activation } = fixture(t);
  const leader = present(await users.find('20261001'));
  const created = await staff.createMember(leader, {
    studentId: '20269902',
    name: '撤销测试',
    homeCampusId: 'campus-nanhu'
  });
  const enrollment = await activation.member(created.member.memberId, leader);
  assert.equal(enrollment.status, 'open');
  assert.deepEqual(enrollment.authorizedCampuses, ['南湖']);
  await activation.changeWhitelist('20269902', { status: 'revoked' }, leader);
  const preview = await staff.importMembers(leader, { csv: 'studentId,name\n20269902,撤销测试' });
  assert.equal(preview.summary.skipped, 1);
  assert.equal((await activation.member(created.member.memberId, leader)).status, 'revoked');
  await assert.rejects(
    activation.submit({
      studentId: '20269902',
      name: '撤销测试',
      homeCampus: '南湖',
      password: 'MemberTest!2026'
    }),
    { status: 400 }
  );
  db.sqlite.exec(
    "INSERT INTO members(id,student_id,name,home_campus_id,status,created_at,updated_at) VALUES('legacy-local','20269903','旧成员','campus-nanhu','active','2026-01-01','2026-01-01'),('legacy-other','20269904','跨校区成员','campus-hunnan','active','2026-01-01','2026-01-01')"
  );
  const state = await activation.member('legacy-local', leader);
  assert.deepEqual(state.authorizedCampuses, ['南湖']);
  assert.equal(state.status, 'unset');
  const configured = await activation.configureMember('legacy-local', {
    authorizedCampuses: state.authorizedCampuses, stateToken: state.stateToken
  }, leader);
  assert.equal(configured.status, 'open');
  await assert.rejects(activation.member('legacy-other', leader), { status: 403 });
});

type ActivationFixture = ReturnType<typeof fixture>;

test('pre-activation corrections keep the member and review uses the verified campus', async (t) => {
  const { staff, users, activation } = fixture(t);
  const leader = present(await users.find('20261001'));
  const { member } = await staff.createMember(leader, {
    studentId: '20269910', name: '原姓名', college: '理学院'
  });
  assert.equal(member.homeCampusId, 'campus-nanhu');
  const oldApplication = await activation.submit({
    studentId: '20269910', name: '原姓名', homeCampus: '南湖', password: 'MemberTest!2026'
  });
  const updated = await staff.updateMember(leader, member.memberId, {
    studentId: '20269911', name: '新姓名', revision: member.revision
  });
  assert.equal(updated.member.memberId, member.memberId);
  assert.equal((await activation.status(oldApplication.id, oldApplication.receipt)).status, 'rejected');
  const submitted = await activation.submit({
    studentId: '20269911', name: '新姓名', homeCampus: '浑南', password: 'MemberTest!2026'
  });
  assert.equal((await activation.requests(leader)).items.find((item) => item.id === submitted.id)?.memberCampus, '南湖');
  assert.equal((await staff.memberList(leader, { status: 'pending' })).items[0]?.memberId, member.memberId);
  await activation.review({ ids: [submitted.id], status: 'approved', identityVerified: true }, leader);
  assert.equal((await users.find('20269911'))?.homeCampus, '南湖');
});
test('legacy colleges are preserved when untouched and can be cleared on member edits', async (t) => {
  const { db, staff, users } = fixture(t);
  const leader = present(await users.find('20261001'));
  const worker = present(await users.find('20261002'));
  const legacy = '继续教育学院';
  db.sqlite.prepare('UPDATE members SET college=? WHERE id=?').run(legacy, worker.memberId);
  const { member } = await staff.ownProfile(worker);
  assert.equal(member.college, legacy);
  const edit = { revision: member.revision, name: '新姓名' };
  await assert.rejects(
    staff.updateMember(leader, worker.memberId, { ...edit, college: legacy }),
    /请选择列表中的学院/
  );
  await assert.rejects(
    staff.ownProfile(worker, { ...edit, college: legacy }),
    /请选择列表中的学院/
  );
  const adminSaved = await staff.updateMember(leader, worker.memberId, {
    revision: member.revision, major: '数学'
  });
  assert.equal(adminSaved.member.college, legacy);
  const selfSaved = await staff.ownProfile(worker, {
    revision: adminSaved.member.revision,
    name: '新姓名'
  });
  assert.equal(selfSaved.member.college, legacy);
  const preview = await staff.importMembers(leader, { csv: '学号,姓名\n20261002,批量更新姓名' });
  assert.equal(preview.summary.conflict, 0);
  assert.equal(preview.items[0]?.status, 'updated');
  const saved = await staff.ownProfile(worker, { revision: selfSaved.member.revision, college: '' });
  assert.equal(saved.member.college, '');
  const updated = await staff.updateMember(leader, worker.memberId, {
    revision: saved.member.revision, college: '国际教育学院'
  });
  assert.equal(updated.member.college, '国际教育学院');
  const clearedByAdmin = await staff.updateMember(leader, worker.memberId, {
    revision: updated.member.revision, college: ''
  });
  assert.equal(clearedByAdmin.member.college, '');
});

test('member edits and both import paths enforce the same college choices', async (t) => {
  const { staff, users } = fixture(t);
  const leader = present(await users.find('20261001'));
  const input = { studentId: '20269920', name: '名单测试', homeCampusId: 'campus-nanhu' };
  const college = '自定义学院';
  await assert.rejects(staff.createMember(leader, { ...input, college }), /学院不在可选列表中/);
  const { member } = await staff.createMember(leader, { ...input, college: '教职工' });
  assert.equal(member.college, '教职工');
  await assert.rejects(
    staff.updateMember(leader, member.memberId, { revision: member.revision, college }),
    { status: 400 }
  );
  const emptyImport = await staff.importMembers(leader, {
    csv: '学号,姓名,学院\n20269920,名单测试,'
  });
  assert.equal(emptyImport.summary.updated, 1);
  assert.equal(emptyImport.items[0]?.college, '');
  const confirmedEmptyImport = await staff.importMembers(leader, {
    csv: '学号,姓名,学院\n20269920,名单测试,',
    confirm: true,
    previewToken: emptyImport.previewToken
  });
  assert.equal(confirmedEmptyImport.mode, 'confirmed');
  assert.equal((await staff.memberDetail(leader, member.memberId)).member.college, '');
  await assert.rejects(staff.importMembers(leader, {
    csv: '学号,姓名,校区,学院\n20269921,名单测试,南湖,自定义学院'
  }), /第 2 行.*学院/);
  const csv = 'studentId,college\n20269920,国际教育学院';
  await assert.rejects(staff.importEducation(leader, {
    csv, collegeByStudentId: { '20269920': college }
  }), /第 2 行.*学院/);
  const preview = await staff.importEducation(leader, { csv });
  assert.equal(preview.items?.[0]?.college, '国际教育学院');
  const clearPreview = await staff.importEducation(leader, {
    csv: 'studentId,college\n20269920,理学院',
    collegeByStudentId: { '20269920': '' }
  });
  assert.equal(clearPreview.items?.[0]?.college, '');
  const cleared = await staff.importEducation(leader, {
    csv: 'studentId,college\n20269920,理学院',
    collegeByStudentId: { '20269920': '' },
    confirm: true,
    previewToken: clearPreview.previewToken,
    expectedRevisions: { '20269920': clearPreview.items?.[0]?.revision }
  });
  assert.equal(cleared.mode, 'confirmed');
});

test('member import reads roster headers and ignores unrelated columns', async (t) => {
  const { staff, users } = fixture(t);
  const leader = present(await users.find('20261001'));
  const rows = [
    '序号\t校区\t部门\t职位\t姓名\t性别\t民族\t政治面貌\t学号\t学院\t专业\t手机号\tQQ号\tGithub用户名\tGithub绑定邮箱\t备注',
    '1\t南湖校区\t硬件部\t部员\t名单样例\t\t\t\t20269930\t理学院\t数学\t\t\t\t\t忽略此列'
  ];
  const preview = await staff.importMembers(leader, { csv: rows.join('\n') });
  assert.equal(preview.summary.created, 1);
  assert.equal(preview.items[0]?.homeCampusId, 'campus-nanhu');
  assert.equal(preview.items[0]?.departmentId, 'dept-hardware');
  assert.equal(preview.items[0]?.major, '数学');
  assert.ok(!JSON.stringify(preview).includes('忽略此列'));
  await assert.rejects(staff.importMembers(leader, {
    csv: '学号,姓名,校区,所属校区\n20269930,名单样例,南湖,浑南'
  }), { status: 400 });
});

test('batch import ignores independent identities and date overrides from CSV and defaults', async (t) => {
  const { db, staff, users } = fixture(t);
  const leader = present(await users.find('20261001'));
  const input = {
    csv: [
      '学号,姓名,校区,部门,职位,交流维修,维修事务,生效日期,结束日期（不含）,exchangeParticipation,maintenanceParticipation,effectiveFrom,effectiveTo',
      '20269931,批量任职,南湖,硬件部,部员,是,是,无效日期,无效日期,true,true,无效日期,无效日期',
      '20269932,基础成员,南湖,,,是,是,无效日期,无效日期,true,true,无效日期,无效日期'
    ].join('\n'),
    defaults: {
      exchangeParticipation: true,
      maintenanceParticipation: true,
      effectiveFrom: '2026-11-01',
      effectiveTo: '2026-12-01'
    }
  };
  const preview = await staff.importMembers(leader, input);
  assert.equal(preview.summary.created, 2);
  await staff.importMembers(leader, { ...input, confirm: true, previewToken: preview.previewToken });
  const repository = staffPlatformRepository(db);
  const posts = await repository.listMemberships('member-20269931');
  assert.deepEqual(
    posts.map(({ assignmentType, effectiveFrom, effectiveTo }) => [
      assignmentType, effectiveFrom, effectiveTo
    ]),
    [['primary', '2026-09-01', '2027-09-01']]
  );
  assert.deepEqual(await repository.listMemberships('member-20269932'), []);
});

type ActivationModel = ActivationFixture & {
  application?: Awaited<ReturnType<ActivationFixture['activation']['submit']>>;
  leader: NonNullable<Awaited<ReturnType<ActivationFixture['users']['find']>>>;
  worker: NonNullable<Awaited<ReturnType<ActivationFixture['users']['find']>>>;
  dispose(): void;
};

async function activationModel(t: import('node:test').TestContext) {
  const studentId = '20269908',
    name = '模型成员';
  const application = { studentId, name, homeCampus: '南湖', password: 'MemberTest!2026' };
  const submit = async (r: ActivationModel) => {
    r.application = await r.activation.submit(application);
  };
  const review = (r: ActivationModel, status: string, extra: { identityVerified?: boolean } = {}) =>
    r.activation.review(
      { ids: [present(r.application).id], status, identityVerified: true, ...extra },
      r.leader
    );
  const edges = modelEdges<ActivationModel>([
    [
      'open',
      'revoked',
      'REVOKE',
      (r) => r.activation.changeWhitelist(studentId, { status: 'revoked' }, r.leader)
    ],
    [
      'revoked',
      'open',
      'REOPEN',
      (r) => r.activation.changeWhitelist(studentId, { status: 'open' }, r.leader)
    ],
    [
      'revoked',
      'revoked',
      'REJECT_SUBMIT',
      (r) => rejectWithoutWrite(r.db, () => submit(r), { status: 400 })
    ],
    ['open', 'pending', 'SUBMIT', submit],
    ['pending', 'approved', 'APPROVE', (r) => review(r, 'approved')],
    ['pending', 'rejected', 'REJECT', (r) => review(r, 'rejected')],
    [
      'pending',
      'revoked',
      'REVOKE_PENDING',
      (r) => r.activation.changeWhitelist(studentId, { status: 'revoked' }, r.leader)
    ],
    [
      'pending',
      'pending',
      'REQUIRE_IDENTITY',
      (r) =>
        rejectWithoutWrite(r.db, () => review(r, 'approved', { identityVerified: false }), {
          status: 400
        })
    ],
    [
      'pending',
      'pending',
      'REJECT_ORDINARY_REVIEW',
      (r) =>
        rejectWithoutWrite(
          r.db,
          () =>
            r.activation.review(
              { ids: [present(r.application).id], status: 'approved', identityVerified: true },
              r.worker
            ),
          { status: 403 }
        )
    ],
    ['rejected', 'pending', 'RESUBMIT', submit],
    [
      'approved',
      'approved',
      'REJECT_SECOND_REVIEW',
      (r) => rejectWithoutWrite(r.db, () => review(r, 'approved'), { status: 409 })
    ],
    [
      'approved',
      'approved',
      'REJECT_REVOKE_ACTIVATED',
      (r) =>
        rejectWithoutWrite(
          r.db,
          () => r.activation.changeWhitelist(studentId, { status: 'revoked' }, r.leader),
          { status: 409 }
        )
    ]
  ]);
  await runModel<ActivationModel>({
    name: 'account-activation',
    initial: 'open',
    edges,
    setup: async () => {
      t.mock.timers.reset();
      const r = fixture(t, true);
      const leader = present(await r.users.find('20261001'));
      const worker = present(await r.users.find('20261002'));
      await r.staff.createMember(leader, { studentId, name, homeCampusId: 'campus-nanhu' });
      return {
        ...r, leader, worker,
        dispose() {
          r.db.sqlite.close();
          t.mock.timers.reset();
        }
      };
    },
    observe: async (r, state: string) => {
      const invitation = r.db.sqlite
        .prepare('SELECT status FROM staff_whitelist WHERE student_id=?')
        .get(studentId);
      assert.equal(
        present(invitation).status,
        state === 'approved' ? 'activated' : state === 'revoked' ? 'revoked' : 'open'
      );
      const account = await r.users.find(studentId);
      assert.equal(!!account, state === 'approved');
      if (account) assert.deepEqual(account.authorizedCampuses, ['南湖']);
      if (r.application && ['pending', 'approved', 'rejected', 'revoked'].includes(state)) {
        const current = await r.activation.status(r.application.id, r.application.receipt);
        assert.equal(current.status, state === 'revoked' ? 'rejected' : state);
      }
    }
  });
}
