DROP TRIGGER activation_approve;
CREATE TRIGGER activation_approve AFTER UPDATE OF status ON activation_requests
WHEN OLD.status='pending' AND NEW.status='approved'
BEGIN
 SELECT RAISE(ABORT,'ACTIVATION_CONFLICT') WHERE NOT EXISTS(SELECT 1 FROM staff_whitelist WHERE student_id=NEW.student_id AND status='open'
 AND (expected_name='' OR expected_name=NEW.name)) OR NOT EXISTS(SELECT 1 FROM whitelist_campus_grants WHERE student_id=NEW.student_id);
 SELECT RAISE(ABORT,'ACTIVATION_MEMBER_CHANGED') WHERE NOT EXISTS(
 SELECT 1 FROM activation_member_bindings b JOIN members m ON m.id=b.member_id AND m.status='active'
 JOIN campuses c ON c.id=m.home_campus_id WHERE b.student_id=NEW.student_id AND m.student_id=NEW.student_id);
 INSERT INTO staff_accounts(account,name,role,home_campus,password_hash,created_at,member_id)
 SELECT NEW.student_id,m.name,w.expected_role,c.name,NEW.password_hash,NEW.reviewed_at,b.member_id
 FROM staff_whitelist w JOIN activation_member_bindings b ON b.student_id=w.student_id
 JOIN members m ON m.id=b.member_id JOIN campuses c ON c.id=m.home_campus_id WHERE w.student_id=NEW.student_id;
 INSERT INTO staff_campus_grants(account,campus) SELECT NEW.student_id,campus FROM whitelist_campus_grants WHERE student_id=NEW.student_id;
 UPDATE staff_whitelist SET status='activated',revision=revision+1 WHERE student_id=NEW.student_id;
 UPDATE activation_requests SET password_hash='' WHERE id=NEW.id;
END;
CREATE TRIGGER member_default_campus_grants AFTER UPDATE OF home_campus_id ON members
WHEN OLD.home_campus_id<>NEW.home_campus_id
BEGIN
 UPDATE staff_campus_grants SET campus=(SELECT name FROM campuses WHERE id=NEW.home_campus_id)
 WHERE account IN (SELECT account FROM staff_accounts WHERE member_id=NEW.id)
 AND campus=(SELECT name FROM campuses WHERE id=OLD.home_campus_id)
 AND (SELECT COUNT(*) FROM staff_campus_grants existing WHERE existing.account=staff_campus_grants.account)=1;
 UPDATE whitelist_campus_grants SET campus=(SELECT name FROM campuses WHERE id=NEW.home_campus_id)
 WHERE student_id=NEW.student_id AND campus=(SELECT name FROM campuses WHERE id=OLD.home_campus_id)
 AND (SELECT COUNT(*) FROM whitelist_campus_grants existing WHERE existing.student_id=NEW.student_id)=1
 AND EXISTS(SELECT 1 FROM activation_member_bindings b JOIN staff_whitelist w ON w.student_id=b.student_id
            WHERE b.student_id=NEW.student_id AND b.member_id=NEW.id AND w.status<>'activated');
 UPDATE staff_whitelist SET revision=revision+1 WHERE student_id=NEW.student_id AND changes()>0;
END;
INSERT INTO staff_release_markers VALUES('activation-member-campus-0060',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
