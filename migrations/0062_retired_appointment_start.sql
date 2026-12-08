DROP VIEW staff_access_campuses;
CREATE VIEW staff_access_campuses AS
 SELECT account,campus FROM staff_campus_grants
 UNION SELECT s.account,c.name FROM staff_accounts s CROSS JOIN campuses c
 WHERE EXISTS(SELECT 1 FROM member_department_memberships mm JOIN departments d ON d.id=mm.department_id AND d.enabled=1
 WHERE mm.member_id=s.member_id AND mm.is_primary=1 AND mm.position_code IN ('deputy_director','director','vice_president','president')
 AND mm.effective_from<=date('now','+8 hours') AND (mm.effective_to IS NULL OR mm.effective_to>date('now','+8 hours')))
 OR EXISTS(SELECT 1 FROM member_special_identities si WHERE si.member_id=s.member_id AND si.code='retired_elder'
 AND date(si.granted_at,'+8 hours')<=date('now','+8 hours') AND si.effective_to>date('now','+8 hours'));
