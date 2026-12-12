import { present } from '../helpers/present.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { database, seedStaff } from '../helpers/database.ts';

for (const directory of ['migrations', 'database/staff-migrations'])
  test(`${directory}: survey grants are archived and replaced by identity permissions`, () => {
    const db = database(directory, '0071_');
    try {
      seedStaff(db, '20261001');
      db.sqlite.exec(`
        INSERT INTO roles(id,code,name,created_at,updated_at)
          VALUES('legacy-survey-role','legacy-survey-role','旧问卷授权','2026-01-01','2026-01-01');
        INSERT INTO role_grants(id,role_id,permission_code,scope_spec)
          VALUES('legacy-survey-manage','legacy-survey-role','survey.manage','{"campuses":"bound"}');
        INSERT INTO member_roles(id,member_id,role_id,effective_from)
          VALUES('legacy-survey-binding','member-20261001','legacy-survey-role','2026-01-01');
      `);
      const grants = present(
        db.sqlite.prepare("SELECT COUNT(*) n FROM role_grants WHERE permission_code LIKE 'survey.%'").get()
      ).n;
      const version = present(
        db.sqlite.prepare("SELECT token_version FROM staff_accounts WHERE account='20261001'").get()
      ).token_version;

      db.sqlite.exec(readFileSync(`${directory}/0071_survey_identity_permissions.sql`, 'utf8'));

      assert.equal(
        present(db.sqlite.prepare("SELECT COUNT(*) n FROM role_grants WHERE permission_code LIKE 'survey.%'").get()).n,
        0
      );
      assert.equal(
        present(db.sqlite.prepare("SELECT COUNT(*) n FROM audit_events WHERE action='authorization.grant.archived' AND id LIKE 'survey-identity-role-grant-%'").get()).n,
        grants
      );
      assert.ok(
        Number(
          present(db.sqlite.prepare("SELECT token_version FROM staff_accounts WHERE account='20261001'").get()).token_version
        ) > Number(version)
      );
      assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      db.sqlite.close();
    }
  });
