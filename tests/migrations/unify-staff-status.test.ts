import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { userRepository } from '../../src/db/users.ts';
import { staffServices } from '../fixtures/staff-services.ts';
import { database, seedStaff } from '../helpers/database.ts';
import { present } from '../helpers/present.ts';

const migration = '0061_unify_staff_status.sql';

for (const directory of ['migrations', 'database/staff-migrations']) {
  test(`migrates disabled logins to member status in ${directory}`, async (context) => {
    const db = database(directory, migration);
    context.after(() => db.sqlite.close());
    seedStaff(db, '20261001');
    seedStaff(db, '20261002');
    db.sqlite.exec(`
      INSERT INTO member_department_memberships(id,member_id,department_id,assignment_type,is_primary,position_code,effective_from,created_at)
      VALUES('leader','member-20261001','dept-office','primary',1,'head','2026-01-01','2026-01-01');
      UPDATE staff_accounts SET status='disabled' WHERE account='20261002';
    `);
    const users = userRepository(db);
    const before = present(await users.find('20261002'));
    db.sqlite.exec(readFileSync(`${directory}/${migration}`, 'utf8'));
    const staff = staffServices(db, '00'.repeat(32));
    const actor = present(await users.find('20261001'));
    const suspended = present(await users.find('20261002'));
    assert.equal(suspended.memberStatus, 'inactive');
    assert.equal(suspended.status, 'disabled');
    assert.ok(suspended.tokenVersion > before.tokenVersion);
    assert.throws(() => db.sqlite.exec("UPDATE staff_accounts SET status='disabled' WHERE account='20261002'"), /USE_MEMBER_STATUS/);
    const detail = await staff.memberDetail(actor, suspended.memberId);
    const restored = await staff.updateMember(actor, suspended.memberId, {
      revision: detail.member.revision,
      college: '理学院',
      status: 'active'
    });
    const active = present(await users.find('20261002'));
    assert.equal(restored.member.status, 'active');
    assert.equal(active.status, 'enabled');
    assert.ok(active.tokenVersion > suspended.tokenVersion);
    assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  });
}
