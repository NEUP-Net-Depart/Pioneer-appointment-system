import type { Membership } from '../shared/staff-types.ts';
import { present } from './helpers/present.ts';
import { runWorkflow } from './fixtures/workflow-seed.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { database, seedStaff } from './helpers/database.ts';
import { staffPlatformRepository } from '../src/db/staff-platform.ts';
import { staffServices } from './fixtures/staff-services.ts';
import { userRepository } from '../src/db/users.ts';

test('combined appointments validate together and advance the member revision once', async (t) => {
  let db: import("./helpers/database.ts").TestDatabase, repository: ReturnType<typeof staffPlatformRepository>, staff: ReturnType<typeof staffServices>, actor: import("../src/db/records.ts").AccountRecord, member: Awaited<ReturnType<typeof staff.createMember>>['member'], revision: number, input: { revision: number; effectiveFrom: string; requestId: string; memberships: Array<{ assignmentType: string; departmentId?: string; positionCode?: string }> }, result: Awaited<ReturnType<typeof staff.addMembership>>;

  await runWorkflow(
    'membership-transaction',
    'initial',
    [
      ['initial', 'CREATE', 'empty'],
      ['empty', 'REJECT_INVALID', 'empty'],
      ['empty', 'REJECT_WRITE_FAILURE', 'empty'],
      ['empty', 'ADD_COMBINED', 'appointed'],
      ['appointed', 'REJECT_DUPLICATE', 'appointed']
    ],
    [
      {
        event: 'CREATE',

        run: async () => {
          db = database();
          t.after(() => db.sqlite.close());
          seedStaff(db, '20261001');
          db.sqlite.exec(
            "INSERT INTO member_department_memberships(id,member_id,department_id,assignment_type,is_primary,position_code,effective_from,created_at) VALUES('head','member-20261001','dept-office','primary',1,'head','2026-01-01','2026-01-01')"
          );
          repository = staffPlatformRepository(db);
          staff = staffServices(db, '00'.repeat(32));
          actor = present(await userRepository(db).find('20261001'));
          ({ member } = await staff.createMember(actor, {
            studentId: '20269902',
            name: '组合任职',
            homeCampusId: 'campus-nanhu'
          }));
          revision = present((await repository.memberRow(member.memberId))).revision;
          input = {
            revision,
            effectiveFrom: '2026-01-01',
            requestId: crypto.randomUUID(),
            memberships: [
              { assignmentType: 'primary', departmentId: 'dept-network', positionCode: 'member' },
              { assignmentType: 'exchange' },
              { assignmentType: 'maintenance_affairs' }
            ]
          };
        }
      },
      {
        event: 'REJECT_INVALID',

        run: async () => {
          await assert.rejects(
            staff.addMembership(actor, member.memberId, {
              ...input,
              memberships: [
                ...input.memberships.slice(0, 2),
                { assignmentType: 'maintenance_affairs', positionCode: 'head' }
              ]
            }),
            { status: 400 }
          );
          assert.equal((await repository.listMemberships(member.memberId)).length, 0);
          assert.equal(present(await repository.memberRow(member.memberId)).revision, revision);
        }
      },
      {
        event: 'REJECT_WRITE_FAILURE',

        run: async () => {
          db.sqlite.exec(
            "CREATE TRIGGER reject_test_affairs BEFORE INSERT ON member_department_memberships WHEN NEW.assignment_type='maintenance_affairs' BEGIN SELECT RAISE(ABORT,'test write failure'); END"
          );
          await assert.rejects(
            staff.addMembership(actor, member.memberId, input),
            /test write failure/
          );
          assert.equal((await repository.listMemberships(member.memberId)).length, 0);
          assert.equal(present(await repository.memberRow(member.memberId)).revision, revision);
        }
      },
      {
        event: 'ADD_COMBINED',

        run: async () => {
          db.sqlite.exec('DROP TRIGGER reject_test_affairs');
          result = await staff.addMembership(actor, member.memberId, input);
          assert.ok('items' in result);
          assert.equal(present(result.items).length, 3);
          assert.equal(present(await repository.memberRow(member.memberId)).revision, revision + 1);
        }
      },
      {
        event: 'REJECT_DUPLICATE',

        run: async () => {
          await assert.rejects(
            staff.addMembership(actor, member.memberId, {
              ...input,
              revision: revision + 1,
              memberships: [{ assignmentType: 'exchange' }, { assignmentType: 'exchange' }]
            }),
            { status: 400 }
          );
          await assert.rejects(
            staff.addMembership(actor, member.memberId, {
              ...input,
              revision: revision + 1,
              memberships: []
            }),
            { status: 400 }
          );
          await assert.rejects(
            staff.addMembership(actor, member.memberId, {
              ...input,
              revision: revision + 1,
              memberships: [{ assignmentType: 'exchange' }]
            }),
            { status: 409 }
          );
          assert.ok('items' in result);
          const next = {
            ...input,
            effectiveFrom: '2027-01-01',
            memberships: [
              {
                assignmentType: 'primary',
                departmentId: 'dept-hardware',
                replacesMembershipId: present(result.items.find((item) => item.isPrimary)).id
              }
            ]
          };
          await assert.rejects(staff.addMembership(actor, member.memberId, next), { status: 409 });
          assert.equal((await repository.listMemberships(member.memberId)).length, 3);
          assert.equal(
            present((await repository.listMemberships(member.memberId)).find((item) => item.isPrimary))
              .effectiveTo,
            '2027-01-01'
          );
        }
      }
    ]
  );
});

test('account and workbench identities contain only effective appointments for ordinary accounts', async (t) => {
  const db = database();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20261001');
  seedStaff(db, '20261002');
  db.sqlite.exec(
    "INSERT INTO member_department_memberships(id,member_id,department_id,assignment_type,is_primary,position_code,effective_from,created_at) VALUES('hardware','member-20261001','dept-hardware','primary',1,'member','2026-01-01','2026-01-01'),('exchange','member-20261001','dept-hardware','exchange',0,'member','2026-01-01','2026-01-01'),('affairs','member-20261001','dept-office','maintenance_affairs',0,'member','2026-01-01','2026-01-01'),('expired','member-20261001','dept-network','maintenance_affairs',0,'member','2025-01-01','2025-01-01'); UPDATE member_department_memberships SET effective_to='2026-01-01' WHERE id='expired';"
  );
  const users = userRepository(db);
  const list = await users.list(['南湖']);
  const detail = present(await users.find('20261001', { withRoles: true }));
  assert.deepEqual(list.find(item => item.account === '20261001')?.identities, detail.identities);
  assert.deepEqual(
    present(detail.identities).map((item) => item.label).sort(),
    ['硬件部部员', '交流维修', '维修事务'].sort()
  );
  const ordinary = present(list.find(item => item.account === '20261002'));
  assert.equal(ordinary.role, 'technician');
  assert.deepEqual(ordinary.identities, []);
  const staff = staffServices(db, '00'.repeat(32));
  const home = await staff.field.home(ordinary);
  assert.deepEqual(home.identities, []);
});

test('independent identities work without selecting a department and cannot overlap or duplicate through import', async (t) => {
  const db = database();
  t.after(() => db.sqlite.close());
  seedStaff(db, '20261001');
  db.sqlite.exec(
    "INSERT INTO member_department_memberships(id,member_id,department_id,assignment_type,is_primary,position_code,effective_from,created_at) VALUES('head','member-20261001','dept-office','primary',1,'head','2026-01-01','2026-01-01');"
  );
  const repository = staffPlatformRepository(db);
  const staff = staffServices(db, '00'.repeat(32));
  const actor = present(await userRepository(db).find('20261001'));
  const { member } = await staff.createMember(actor, {
    studentId: '20269901',
    name: '独立身份测试',
    homeCampusId: 'campus-nanhu',
    exchangeParticipation: true,
    effectiveFrom: '2026-01-01'
  });
  const add = async (assignmentType: Membership['assignmentType'], extra = {}) =>
    staff.addMembership(actor, member.memberId, {
      assignmentType,
      effectiveFrom: '2026-01-01',
      revision: present((await repository.memberRow(member.memberId))).revision,
      requestId: crypto.randomUUID(),
      ...extra
    });
  await add('maintenance_affairs');
  assert.deepEqual((await repository.listMemberships(member.memberId)).map(post => post.effectiveTo), ['2027-01-01', '2027-01-01']);
  await assert.rejects(add('exchange'), { status: 409 });
  await assert.rejects(add('maintenance_affairs', { departmentId: 'dept-office' }), {
    status: 409
  });
  await assert.rejects(add('maintenance_affairs', { positionCode: 'head' }), { status: 400 });
  db.sqlite
    .prepare(
      "UPDATE member_department_memberships SET department_id='dept-office' WHERE member_id=? AND assignment_type='maintenance_affairs'"
    )
    .run(member.memberId);
  const preview = await staff.importMembers(actor, {
    csv: 'studentId,name\n20269901,独立身份测试',
    defaults: {
      homeCampusId: 'campus-nanhu',
      exchangeParticipation: true,
      maintenanceParticipation: true,
      effectiveFrom: '2026-01-01'
    }
  });
  assert.equal(preview.summary.skipped, 1);
});
