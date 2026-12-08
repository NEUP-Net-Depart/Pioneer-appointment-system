UPDATE staff_accounts
SET token_version=token_version+1, auth_version=auth_version+1
WHERE member_id IN (SELECT member_id FROM staff_accounts WHERE status='disabled');

UPDATE members SET status='inactive', revision=revision+1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE status='active' AND id IN (SELECT member_id FROM staff_accounts WHERE status='disabled');

DROP TRIGGER staff_account_member_sync;
DROP TRIGGER repair_link_insert;
DROP TRIGGER repair_link_update;
UPDATE staff_accounts SET status='enabled' WHERE status='disabled';

CREATE TRIGGER staff_legacy_status_insert BEFORE INSERT ON staff_accounts
WHEN NEW.status<>'enabled' BEGIN
 SELECT RAISE(ABORT,'USE_MEMBER_STATUS');
END;
CREATE TRIGGER staff_legacy_status_update BEFORE UPDATE OF status ON staff_accounts
WHEN NEW.status<>'enabled' BEGIN
 SELECT RAISE(ABORT,'USE_MEMBER_STATUS');
END;

CREATE TRIGGER staff_account_member_sync AFTER INSERT ON staff_accounts WHEN NEW.member_id IS NULL
BEGIN
 INSERT OR IGNORE INTO members(id,name,student_id,home_campus_id,status,created_at,updated_at)
 VALUES('member-'||NEW.account,NEW.name,CASE WHEN NEW.account GLOB '[0-9]*' THEN NEW.account ELSE NULL END,
 CASE NEW.home_campus WHEN '南湖' THEN 'campus-nanhu' WHEN '浑南' THEN 'campus-hunnan' END,
 'active',NEW.created_at,NEW.created_at);
 INSERT INTO member_roles(id,member_id,role_id,scope_bindings,effective_from,reason)
 SELECT 'member-role-'||NEW.account,'member-'||NEW.account,r.id,'{"all":true}',substr(NEW.created_at,1,10),'受保护系统账号'
 FROM roles r WHERE r.code='superadmin' AND NEW.protected=1 AND changes()>0;
 UPDATE staff_accounts SET member_id='member-'||NEW.account WHERE account=NEW.account AND member_id IS NULL;
END;

CREATE TRIGGER repair_link_insert BEFORE INSERT ON appointments WHEN NEW.parent_appointment_id IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'REPAIR_LINK_INVALID') WHERE NEW.id=NEW.parent_appointment_id OR NEW.link_kind IS NULL OR NEW.link_kind NOT IN ('continuation','recurrence','repair_induced')
 OR NOT EXISTS(SELECT 1 FROM appointments p WHERE p.id=NEW.parent_appointment_id AND p.status='completed' AND p.student_id=NEW.student_id)
 OR NOT EXISTS(SELECT 1 FROM staff_access_campuses g JOIN appointments p ON p.campus=g.campus WHERE p.id=NEW.parent_appointment_id AND g.account=NEW.linked_by)
 OR NOT EXISTS(SELECT 1 FROM staff_access_campuses g WHERE g.campus=NEW.campus AND g.account=NEW.linked_by)
 OR NOT EXISTS(SELECT 1 FROM staff_accounts s JOIN members m ON m.id=s.member_id WHERE s.account=NEW.linked_by AND m.status='active');
END;

CREATE TRIGGER repair_link_update BEFORE UPDATE OF parent_appointment_id,link_kind ON appointments WHEN NEW.parent_appointment_id IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'REPAIR_LINK_INVALID') WHERE OLD.parent_appointment_id IS NOT NULL OR NEW.id=NEW.parent_appointment_id
 OR NEW.status NOT IN ('booked','in_progress') OR NEW.link_kind IS NULL OR NEW.link_kind NOT IN ('continuation','recurrence','repair_induced')
 OR NOT EXISTS(SELECT 1 FROM appointments p WHERE p.id=NEW.parent_appointment_id AND p.status='completed' AND p.student_id=NEW.student_id)
 OR NOT EXISTS(SELECT 1 FROM staff_access_campuses g JOIN appointments p ON p.campus=g.campus WHERE p.id=NEW.parent_appointment_id AND g.account=NEW.linked_by)
 OR NOT EXISTS(SELECT 1 FROM staff_access_campuses g WHERE g.campus=NEW.campus AND g.account=NEW.linked_by)
 OR NOT EXISTS(SELECT 1 FROM staff_accounts s JOIN members m ON m.id=s.member_id WHERE s.account=NEW.linked_by AND m.status='active');
END;
