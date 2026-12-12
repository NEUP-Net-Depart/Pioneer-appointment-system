-- Survey access follows current organization identity and is no longer delegated through roles.
INSERT INTO audit_events(id,action,source_ref,before_json,reason,occurred_at)
 SELECT 'survey-identity-role-grant-'||id,'authorization.grant.archived',
 json_object('module','authorization','type','role_grant','id',id),
 json_object('id',id,'role_id',role_id,'permission_code',permission_code,'scope_spec',scope_spec,
 'condition_spec',condition_spec,'validity_spec',validity_spec,'revision',revision),
 '问卷权限改由副站长、站长、副主席、主席、退休老登或系统管理员身份决定',
 strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM role_grants WHERE permission_code IN
 ('survey.read','survey.manage','survey.response.read','survey.analytics.read','survey.export');

DELETE FROM role_grants WHERE permission_code IN
 ('survey.read','survey.manage','survey.response.read','survey.analytics.read','survey.export');

INSERT INTO staff_release_markers VALUES('survey-identity-permissions-0071',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
