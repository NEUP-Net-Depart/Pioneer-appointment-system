import type { Database } from '../platform/environment.ts';
import type {
  SurveyAssignmentStatus,
  SurveyCollectionStatus,
  SurveyWritableCollectionStatus,
  SurveyDefinition,
  SurveyPolicy
} from '../../shared/surveys.ts';
import { publicResourceRef } from '../platform/contracts.ts';
import { CAMPUSES } from '../../shared/constants.ts';

export interface SurveyRow {
  id: string;
  code: string;
  name: string;
  status: 'draft' | 'active' | 'archived';
  current_version_id: string | null;
  draft_json: string | null;
  definition_json: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}
export interface VersionRow {
  id: string;
  survey_id: string;
  version: number;
  title: string;
  description: string;
  completion_message: string;
  definition_json: string;
  submission_policy: SurveyPolicy;
  published_at: string;
  published_by: string;
}
export interface CampaignRow {
  id: string;
  survey_id: string;
  version_id: string | null;
  campuses_json: string;
  record_campuses_json: string;
  status: SurveyCollectionStatus;
  expires_at: string | null;
  opened_at: string | null;
  closed_at: string | null;
  revision: number;
  survey_code: string;
}
// The owner mapping is the only way to address collection settings. Old rows are
// still used when resolving previously issued links, never as separate settings.
const campaignEntries = `SELECT b.campaign_id id,s.id survey_id,s.code survey_code,c.version_id,
  coalesce(c.campuses_json,'${JSON.stringify(CAMPUSES)}') campuses_json,
  (SELECT json_group_array(DISTINCT p.campus) FROM survey_assignments a JOIN appointments p ON p.id=a.appointment_id
    WHERE a.survey_id=s.id) record_campuses_json,
  coalesce(c.status,'draft') status,c.expires_at,c.opened_at,c.closed_at,coalesce(c.revision,0) revision
  FROM survey_campaign_settings b JOIN surveys s ON s.id=b.survey_id
  LEFT JOIN survey_campaigns c ON c.id=b.campaign_id`;
export interface AssignmentRow {
  id: string;
  appointment_id: string;
  created_at: string;
  expires_at: string;
  first_opened_at: string | null;
  last_opened_at: string | null;
  opened_count: number;
  submitted_at: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
  revision: number;
  repair_number: string | null;
  campus: string;
  survey_code: string;
  survey_name: string;
  collection_status: SurveyCollectionStatus | null;
  status: SurveyAssignmentStatus;
}
export type SurveyLinkStatus = SurveyAssignmentStatus | 'expired' | 'paused' | 'closed';
interface PublicRow extends Pick<VersionRow, 'definition_json' | 'completion_message'> {
  id: string;
  content_id: string;
  status: SurveyLinkStatus;
  locked_at: string | null;
  answers_json: string | null;
  submitted_at: string | null;
}
export interface Audit {
  memberId: string;
  account: string;
  requestId: string;
  now: string;
}
export interface AssignmentFilter {
  campuses: readonly string[];
  survey?: string;
  appointment?: string;
  from?: string;
  to?: string;
  status?: SurveyAssignmentStatus;
}

const invalid = `julianday(a.expires_at) IS NULL OR json_type(v.definition_json,'$.questions') IS NOT 'array'`;
const ownerJoins = `LEFT JOIN survey_campaign_settings owner ON owner.survey_id=a.survey_id
  LEFT JOIN survey_campaigns main ON main.id=owner.campaign_id`;
const effectiveStatus = `CASE
  WHEN main.status='archived' OR c.status='archived' THEN 'archived'
  WHEN main.status='closed' OR c.status='closed' THEN 'closed'
  WHEN main.status='paused' OR c.status='paused' THEN 'paused'
  ELSE c.status END`;
const linkState = `CASE
  WHEN ${invalid} THEN 'error'
  WHEN a.revoked_at IS NOT NULL AND a.revoke_reason='campaign_closed' THEN 'closed'
  WHEN a.revoked_at IS NOT NULL THEN 'revoked'
  WHEN (${effectiveStatus}) IN ('closed','archived') AND a.submitted_at IS NULL THEN 'closed'
  WHEN a.expires_at<=?1 THEN 'expired'
  WHEN a.submitted_at IS NOT NULL THEN 'submitted'
  WHEN (${effectiveStatus})='paused' THEN 'paused' WHEN c.status='draft' THEN 'draft'
  WHEN a.first_opened_at IS NOT NULL THEN 'opened' ELSE 'ready' END`;
const publicLinkState = `CASE WHEN ${invalid} THEN 'error'
  WHEN (${effectiveStatus}) IN ('closed','archived') AND a.revoked_at IS NULL THEN 'closed'
  WHEN (a.revoked_at IS NOT NULL OR a.expires_at<=?1) THEN (${linkState})
  WHEN (${effectiveStatus}) IN ('draft','paused') THEN (${effectiveStatus}) ELSE (${linkState}) END`;
// Keep the access rules separate from the grouped status returned to staff.
const recordState = `CASE (${linkState})
  WHEN 'expired' THEN 'revoked'
  WHEN 'paused' THEN 'draft'
  WHEN 'closed' THEN 'draft'
  ELSE (${linkState}) END`;
const open = `a.revoked_at IS NULL AND a.expires_at>?1 AND (a.campaign_id IS NULL OR c.status='active')
  AND coalesce(main.status,'active') NOT IN ('paused','closed','archived')`;
const joins = `FROM survey_assignments a JOIN appointments p ON p.id=a.appointment_id
  JOIN surveys s ON s.id=a.survey_id JOIN survey_versions v ON v.id=a.version_id LEFT JOIN survey_campaigns c ON c.id=a.campaign_id
  ${ownerJoins}`;
const columns = `a.id,a.appointment_id,a.created_at,a.expires_at,
  a.first_opened_at,a.last_opened_at,a.opened_count,a.submitted_at,a.revoked_at,a.revoke_reason,a.revision,
  p.repair_number,p.campus,s.code survey_code,s.name survey_name,(${effectiveStatus}) collection_status,${recordState} status`;
const liveDuplicate = `a.revoked_at IS NULL AND a.expires_at>?1 AND (a.campaign_id IS NULL OR c.status IN ('draft','active','paused'))`;

function where(filter: AssignmentFilter) {
  const clauses = ['p.campus IN (SELECT value FROM json_each(?))'];
  const params = [JSON.stringify(filter.campuses)];
  function add(value: string | undefined, sql: string) {
    if (value) {
      clauses.push(sql);
      params.push(value);
    }
  }
  add(filter.survey, 's.code=?');
  if (filter.appointment) {
    clauses.push('(p.id=? OR p.repair_number=?)');
    params.push(filter.appointment, filter.appointment);
  }
  add(filter.from, 'a.created_at>=?');
  add(filter.to, 'a.created_at<?');
  add(filter.status, `(${recordState})=?`);
  return { sql: clauses.join(' AND '), params };
}

export function surveyRepository(db: Database) {
  const q = (sql: string, ...bindings: unknown[]) => db.prepare(sql).bind(...bindings);
  const all = async <T>(sql: string, ...bindings: unknown[]) =>
    (await q(sql, ...bindings).all<T>()).results;
  const audit = (
    actor: Audit,
    event: string,
    type: string,
    id: string,
    data: object,
    changed = false
  ) =>
    q(
      `INSERT INTO audit_events(id,actor_member_id,actor_account,action,source_ref,after_json,request_id,occurred_at)
    SELECT ?,?,?,?,?,?,?,? ${changed ? 'WHERE changes()>0' : ''}`,
      crypto.randomUUID(),
      actor.memberId,
      actor.account,
      `survey.${event}`,
      JSON.stringify(publicResourceRef('surveys', type, id)),
      JSON.stringify(data),
      actor.requestId,
      actor.now
    );
  const auditAssignments = (actor: Audit, event: string, selected: string, value: string) =>
    q(
      `INSERT INTO audit_events(id,actor_member_id,actor_account,action,source_ref,after_json,request_id,occurred_at)
     SELECT lower(hex(randomblob(16))),?,?,?,json_object('module','surveys','type','assignment','id',id),
      json_object('surveyCode',(SELECT code FROM surveys WHERE id=survey_id),'appointmentId',appointment_id,'versionId',version_id,'reason',revoke_reason),?,?
     FROM survey_assignments WHERE ${selected}`,
      actor.memberId,
      actor.account,
      `survey.assignment.${event}`,
      actor.requestId,
      actor.now,
      value
    );
  const collection = (code: string) =>
    q(`SELECT * FROM (${campaignEntries}) c WHERE c.survey_code=?`, code).first<CampaignRow>();
  const assignment = (now: string, id: string) =>
    q(`SELECT ${columns} ${joins} WHERE a.id=?`, now, id).first<AssignmentRow>();
  // Legacy links work only until the record is given a short ID.
  const access = `s.code=?2 AND (a.short_code=?3 OR (a.short_code IS NULL AND a.assignment_code=?3))`;
  const publicJoins = `${joins} JOIN survey_versions latest ON latest.id=s.current_version_id`;
  const publicRow = (now: string, survey: string, code: string) =>
    q(
      `SELECT a.id,latest.id content_id,latest.definition_json,latest.completion_message,r.locked_at,r.answers_json,a.submitted_at,
     ${publicLinkState} status ${publicJoins}
     LEFT JOIN survey_responses r ON r.id=a.id WHERE ${access}`,
      now,
      survey,
      code
    ).first<PublicRow>();

  const surveyProjection =
    'SELECT s.*,v.definition_json FROM surveys s LEFT JOIN survey_versions v ON v.id=s.current_version_id';
  return {
    survey: (code: string) => q(surveyProjection + ' WHERE s.code=?', code).first<SurveyRow>(),
    previewContent: (code: string) =>
      q(
        'SELECT s.id,v.id content_id,v.definition_json FROM surveys s JOIN survey_versions v ON v.id=s.current_version_id WHERE s.code=?',
        code
      ).first<{ id: string; content_id: string; definition_json: string }>(),
    surveys: () => all<SurveyRow>(surveyProjection + ' ORDER BY s.created_at DESC,s.id'),
    version: (id: string) =>
      q(
        'SELECT v.*,s.status survey_status FROM survey_versions v JOIN surveys s ON s.id=v.survey_id WHERE v.id=?',
        id
      ).first<VersionRow & { survey_status: SurveyRow['status'] }>(),
    async createSurvey(
      actor: Audit,
      id: string,
      code: string,
      name: string,
      definition: SurveyDefinition
    ) {
      await db.batch([
        q(
          'INSERT INTO surveys(id,code,name,draft_json,created_at,updated_at) VALUES(?,?,?,?,?,?)',
          id,
          code,
          name,
          JSON.stringify(definition),
          actor.now,
          actor.now
        ),
        q('INSERT INTO survey_campaign_settings(survey_id,campaign_id) VALUES(?,?)', id, id),
        audit(actor, 'created', 'survey', id, { code })
      ]);
    },
    async editSurvey(
      actor: Audit,
      row: SurveyRow,
      id: string,
      name: string,
      definition: SurveyDefinition
    ) {
      const [result] = await db.batch([
        q(
          `INSERT INTO survey_versions(id,survey_id,version,title,description,completion_message,definition_json,submission_policy,published_at,published_by)
         SELECT ?,s.id,coalesce((SELECT max(v.version) FROM survey_versions v WHERE v.survey_id=s.id),0)+1,?,?,?,?,?,?,?
         FROM surveys s WHERE s.id=? AND s.revision=? AND s.status<>'archived' AND NOT EXISTS (
           SELECT 1 FROM survey_campaign_settings b JOIN survey_campaigns c ON c.id=b.campaign_id
           WHERE b.survey_id=s.id AND c.status='archived'
         )`,
          id,
          definition.title,
          definition.description,
          definition.completionMessage,
          JSON.stringify(definition),
          definition.policy,
          actor.now,
          actor.memberId,
          row.id,
          row.revision
        ),
        q(
          `UPDATE surveys SET current_version_id=?,name=?,draft_json=NULL,status='active',revision=revision+1,updated_at=? WHERE id=? AND EXISTS(SELECT 1 FROM survey_versions WHERE id=?)`,
          id,
          name,
          actor.now,
          row.id,
          id
        ),
        audit(actor, 'edited', 'survey', row.id, { code: row.code }, true),
        ...(row.status === 'draft'
          ? [
              q(
                `INSERT INTO audit_events(id,actor_member_id,actor_account,action,source_ref,after_json,request_id,occurred_at)
          SELECT ?,?,?,'survey.enabled',?,?,?,? WHERE EXISTS(SELECT 1 FROM survey_versions WHERE id=?)`,
                crypto.randomUUID(),
                actor.memberId,
                actor.account,
                JSON.stringify(publicResourceRef('surveys', 'survey', row.id)),
                '{}',
                actor.requestId,
                actor.now,
                id
              )
            ]
          : [])
      ]);
      return result.meta.changes > 0;
    },
    async deleteSurvey(actor: Audit, row: SurveyRow) {
      // D1 executes the batch atomically. Guard every statement so a stale request
      // cannot remove children, even if it loses the race with a content edit.
      const target = 'SELECT id FROM surveys WHERE id=?1 AND revision=?2';
      const children = `SELECT id FROM survey_assignments WHERE survey_id IN (${target})`;
      const args = [row.id, row.revision];
      const results = await db.batch([
        q(`DELETE FROM survey_response_revisions WHERE response_id IN (${children})`, ...args),
        q(`DELETE FROM survey_responses WHERE id IN (${children})`, ...args),
        q(`DELETE FROM survey_assignments WHERE survey_id IN (${target})`, ...args),
        q(`DELETE FROM survey_campaign_settings WHERE survey_id IN (${target})`, ...args),
        q(
          `DELETE FROM survey_campaigns WHERE version_id IN (
           SELECT id FROM survey_versions WHERE survey_id IN (${target})
         )`,
          ...args
        ),
        q(`UPDATE surveys SET current_version_id=NULL WHERE id IN (${target})`, ...args),
        q(`DELETE FROM survey_versions WHERE survey_id IN (${target})`, ...args),
        q('DELETE FROM surveys WHERE id=?1 AND revision=?2', ...args),
        audit(actor, 'deleted', 'survey', row.id, { code: row.code }, true)
      ]);
      return results.at(-2)?.meta.changes === 1;
    },
    collection,
    collections: (campuses: readonly string[]) =>
      all<CampaignRow>(
        `SELECT * FROM (${campaignEntries}) c
      WHERE EXISTS(SELECT 1 FROM json_each(c.campuses_json) WHERE value IN (SELECT value FROM json_each(?)))`,
        JSON.stringify(campuses)
      ),
    async configureCampaign(actor: Audit, row: CampaignRow, campuses: string[], expires: string) {
      const data = JSON.stringify(campuses);
      const [result] = await db.batch([
        ...(row.version_id
          ? [
              q(
                `UPDATE survey_campaigns SET campuses_json=?1,expires_at=?2,revision=revision+1
              WHERE id=?3 AND revision=?4 AND status IN ('draft','active','paused') AND (
                (json_array_length(campuses_json)=json_array_length(?1) AND NOT EXISTS(
                   SELECT value FROM json_each(campuses_json) EXCEPT SELECT value FROM json_each(?1)
                )) OR (status='draft' AND NOT EXISTS(SELECT 1 FROM survey_assignments WHERE survey_id=?5))
              )`,
                data,
                expires,
                row.id,
                row.revision,
                row.survey_id
              )
            ]
          : [
              q(
                `INSERT INTO survey_campaigns(id,name,version_id,campuses_json,expires_at,created_at,created_by,revision)
              SELECT b.campaign_id,s.name,s.current_version_id,?,?,s.created_at,?,1
              FROM survey_campaign_settings b JOIN surveys s ON s.id=b.survey_id
              WHERE b.campaign_id=? AND NOT EXISTS(SELECT 1 FROM survey_campaigns c WHERE c.id=b.campaign_id)
              AND s.status='active' AND s.current_version_id IS NOT NULL`,
                data,
                expires,
                actor.memberId,
                row.id
              )
            ]),
        audit(actor, 'campaign.configured', 'survey', row.survey_id, { campuses, expires }, true)
      ]);
      return result.meta.changes > 0;
    },
    async campaignStatus(actor: Audit, row: CampaignRow, status: SurveyWritableCollectionStatus) {
      const event =
        status === 'active' ? (row.status === 'paused' ? 'resumed' : 'activated') : status;
      const [result] = await db.batch([
        q(
          `UPDATE survey_campaigns SET status=?1,revision=revision+1,
        opened_at=CASE WHEN ?1='active' THEN coalesce(opened_at,?2) ELSE opened_at END
        WHERE id=?3 AND revision=?4 AND status=?5 AND (?1='paused' OR expires_at>?2)
          AND EXISTS(SELECT 1 FROM surveys s WHERE s.id=?6 AND s.status='active')`,
          status,
          actor.now,
          row.id,
          row.revision,
          row.status,
          row.survey_id
        ),
        audit(actor, `campaign.${event}`, 'survey', row.survey_id, { status }, true)
      ]);
      return result.meta.changes > 0;
    },
    appointments: (campuses: readonly string[], status: string, search: string, offset: number) =>
      all<{
        id: string;
        repair_number: string | null;
        campus: string;
        status: string;
        date: string;
      }>(
        `SELECT id,repair_number,campus,status,date FROM appointments WHERE campus IN (SELECT value FROM json_each(?))
      AND (?='' OR status=?) AND (?='' OR id=? OR instr(coalesce(repair_number,''),?)>0)
      ORDER BY (status='completed') DESC,date DESC,id DESC LIMIT 51 OFFSET ?`,
        JSON.stringify(campuses),
        status,
        status,
        search,
        search,
        search,
        offset
      ),
    appointmentCampuses: (ids: string[]) =>
      all<{ id: string; campus: string }>(
        'SELECT id,campus FROM appointments WHERE id IN (SELECT value FROM json_each(?))',
        JSON.stringify(ids)
      ),
    assignment,
    assignmentScopes: (ids: string[]) =>
      all<{ id: string; campus: string; collection_status: SurveyCollectionStatus | null }>(
        `SELECT a.id,p.campus,(${effectiveStatus}) collection_status ${joins} WHERE a.id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(ids)
      ),
    async assignments(now: string, filter: AssignmentFilter, offset: number) {
      const w = where(filter);
      return all<AssignmentRow>(
        `SELECT ${columns} ${joins} WHERE ${w.sql} ORDER BY a.created_at DESC,a.id DESC LIMIT 51 OFFSET ?`,
        now,
        ...w.params,
        offset
      );
    },
    duplicates: (now: string, survey: string, ids: string[], campaignId: string | null) =>
      all<Pick<AssignmentRow, 'id' | 'appointment_id'>>(
        `SELECT a.id,a.appointment_id FROM survey_assignments a LEFT JOIN survey_campaigns c ON c.id=a.campaign_id
       WHERE a.appointment_id IN (SELECT value FROM json_each(?2)) AND a.survey_id=?3 AND (${liveDuplicate} OR a.campaign_id=?4)`,
        now,
        JSON.stringify(ids),
        survey,
        campaignId
      ),
    async generate(
      actor: Audit,
      version: VersionRow,
      candidates: { id: string; code: string; appointment: string }[],
      campaign: CampaignRow,
      expiry: string,
      strategy: 'reuse' | 'replace' | 'new',
      campuses: string[],
      managedCampuses: string[]
    ) {
      const op = crypto.randomUUID();
      const selectedIds = JSON.stringify(candidates.map((row) => row.appointment));
      // Guard every write against stale settings, missing orders, and scope changes.
      const eligible = `EXISTS (
          SELECT 1 FROM survey_campaign_settings owner JOIN survey_campaigns c ON c.id=owner.campaign_id
          JOIN surveys s ON s.id=owner.survey_id
          WHERE s.id=?3 AND s.status='active' AND c.id=?4 AND c.version_id=?6 AND c.revision=?7
            AND c.status IN ('draft','active','paused') AND c.expires_at>?1
            AND (c.status='active' OR (
              NOT EXISTS (SELECT 1 FROM json_each(c.campuses_json) WHERE value NOT IN (SELECT value FROM json_each(?11)))
              AND NOT EXISTS (SELECT 1 FROM survey_assignments a JOIN appointments p ON p.id=a.appointment_id
                WHERE a.survey_id=s.id AND p.campus NOT IN (SELECT value FROM json_each(?11)))
            ))
        ) AND NOT EXISTS (
          SELECT 1 FROM json_each(?10) selected LEFT JOIN appointments p ON p.id=selected.value
          WHERE p.id IS NULL OR p.campus NOT IN (SELECT value FROM json_each(?5))
        )`;
      const candidatesSql = `FROM json_each(?2) j JOIN appointments p ON p.id=json_extract(j.value,'$.appointment')
        WHERE (${eligible})
          AND NOT EXISTS(SELECT 1 FROM survey_assignments a WHERE a.campaign_id=?4 AND a.appointment_id=p.id)`;
      const args = (data: string, expiresOrOperation: string) => [
        actor.now,
        data,
        version.survey_id,
        campaign.id,
        JSON.stringify(campuses),
        version.id,
        campaign.revision,
        actor.memberId,
        expiresOrOperation,
        selectedIds,
        JSON.stringify(managedCampuses)
      ];
      const batch = [q(`SELECT 1 WHERE ${eligible}`, ...args('[]', expiry))];
      const inserts: number[] = [];
      // Limit each JSON bind, not the user selection. The D1 batch remains atomic.
      for (let start = 0; start < candidates.length; start += 1000) {
        const data = JSON.stringify(candidates.slice(start, start + 1000));
        if (strategy === 'replace') {
          batch.push(
            q(
              `UPDATE survey_assignments SET revoked_at=?1,revoked_by=?8,revoke_reason='replaced',revoke_operation=?9,revision=revision+1
          WHERE id IN (SELECT a.id FROM survey_assignments a LEFT JOIN survey_campaigns c ON c.id=a.campaign_id
           WHERE a.survey_id=?3 AND ${liveDuplicate} AND a.appointment_id IN (SELECT p.id ${candidatesSql}))`,
              ...args(data, op)
            )
          );
        }
        inserts.push(batch.length);
        batch.push(
          q(
            `INSERT INTO survey_assignments(id,campaign_id,appointment_id,survey_id,version_id,assignment_code,short_code,created_at,created_by,expires_at)
         SELECT json_extract(j.value,'$.id'),?4,p.id,?3,?6,replace(json_extract(j.value,'$.id'),'-',''),json_extract(j.value,'$.code'),?1,?8,?9
         ${candidatesSql} ${
           strategy === 'reuse'
             ? `AND NOT EXISTS(SELECT 1 FROM survey_assignments a LEFT JOIN survey_campaigns c ON c.id=a.campaign_id
           WHERE a.appointment_id=p.id AND a.survey_id=?3 AND ${liveDuplicate})`
             : ''
         } RETURNING id,appointment_id`,
            ...args(data, expiry)
          ),
          auditAssignments(
            actor,
            'created',
            "id IN (SELECT json_extract(value,'$.id') FROM json_each(?))",
            data
          )
        );
      }
      if (strategy === 'replace')
        batch.push(auditAssignments(actor, 'revoked', 'revoke_operation=?', op));
      if (campaign.status !== 'active') {
        batch.push(
          q(
            `UPDATE survey_campaigns SET status='active',revision=revision+1,
            opened_at=coalesce(opened_at,?1) WHERE id=?4 AND (${eligible})`,
            ...args('[]', expiry)
          ),
          audit(
            actor,
            campaign.status === 'paused' ? 'campaign.resumed' : 'campaign.activated',
            'survey',
            campaign.survey_id,
            { status: 'active', source: 'batch_issue' },
            true
          )
        );
      }
      const results = await db.batch(batch);
      return results[0].results.length
        ? inserts.flatMap(
            (index) => results[index].results as { id: string; appointment_id: string }[]
          )
        : null;
    },
    async revoke(
      actor: Audit,
      campuses: string[],
      ids: string[] | null,
      surveyId: string | null,
      onlyUnsubmitted: boolean,
      reason: string,
      expectedRevision: number | null
    ) {
      const op = crypto.randomUUID();
      const [result] = await db.batch([
        q(
          `UPDATE survey_assignments SET revoked_at=?,revoked_by=?,revoke_reason=?,revoke_operation=?,revision=revision+1
        WHERE revoked_at IS NULL AND (?=0 OR submitted_at IS NULL)
        AND (? IS NULL OR id IN (SELECT value FROM json_each(?))) AND (? IS NULL OR survey_id=?)
        AND (? IS NULL OR revision=?)
        AND NOT EXISTS(SELECT 1 FROM survey_campaigns c WHERE c.id=campaign_id AND c.status='archived')
        AND NOT EXISTS(SELECT 1 FROM survey_campaign_settings b JOIN survey_campaigns c ON c.id=b.campaign_id WHERE b.survey_id=survey_assignments.survey_id AND c.status='archived')
        AND appointment_id IN (SELECT id FROM appointments WHERE campus IN (SELECT value FROM json_each(?))) RETURNING id`,
          actor.now,
          actor.memberId,
          reason,
          op,
          onlyUnsubmitted ? 1 : 0,
          ids ? JSON.stringify(ids) : null,
          JSON.stringify(ids),
          surveyId,
          surveyId,
          expectedRevision,
          expectedRevision,
          JSON.stringify(campuses)
        ),
        auditAssignments(actor, 'revoked', 'revoke_operation=?', op)
      ]);
      return result.results.length;
    },
    async rotate(actor: Audit, row: AssignmentRow, code: string, expiry: string) {
      const [result] = await db.batch([
        q(
          `UPDATE survey_assignments SET short_code=?,expires_at=?,revoked_at=NULL,revoked_by=NULL,revoke_reason=NULL,revoke_operation=NULL,
        revision=revision+1 WHERE id=? AND revision=?
        AND NOT EXISTS(SELECT 1 FROM survey_campaign_settings b JOIN survey_campaigns c ON c.id=b.campaign_id
          WHERE b.survey_id=survey_assignments.survey_id AND c.status IN ('closed','archived'))
        AND (campaign_id IS NULL OR EXISTS(SELECT 1 FROM survey_campaigns c WHERE c.id=campaign_id AND c.status IN ('draft','active','paused')))`,
          code,
          expiry,
          row.id,
          row.revision
        ),
        audit(actor, 'assignment.regenerated', 'assignment', row.id, { expiresAt: expiry }, true)
      ]);
      return result.meta.changes > 0;
    },
    async exportRows(
      now: string,
      filter: AssignmentFilter,
      ids: string[] | null,
      responses: boolean
    ) {
      const w = where(filter);
      return all<
        AssignmentRow & {
          name: string;
          email: string;
          phone: string;
          contact_type: string;
          contact_value: string;
          social: string;
          public_id: string;
          answers_json: string;
          questions: string;
        }
      >(
        `SELECT ${columns},${responses
          ? "r.answers_json,d.definition_json questions,'' name,'' email,'' phone,'' contact_type,'' contact_value,'' social,'' public_id"
          : "p.name,p.email,p.phone,p.contact_type,p.contact_value,p.social,coalesce(a.short_code,a.assignment_code) public_id,'' answers_json,'' questions"}
        ${joins} ${responses ? 'JOIN survey_responses r ON r.id=a.id JOIN survey_versions d ON d.id=r.definition_id' : `WHERE a.revoked_at IS NULL AND a.expires_at>?1 AND coalesce((${effectiveStatus}),'active') IN ('draft','active','paused')`}
        ${responses ? 'WHERE' : 'AND'} ${w.sql} AND (? IS NULL OR a.id IN (SELECT value FROM json_each(?))) ORDER BY a.created_at DESC,a.id DESC LIMIT 2001`,
        now,
        ...w.params,
        ids && JSON.stringify(ids),
        JSON.stringify(ids)
      );
    },
    async detail(actor: Audit, id: string) {
      const result = await q(
        `SELECT r.answers_json,r.first_submitted_at,r.last_submitted_at,r.submission_count,r.locked_at,v.definition_json
        FROM survey_responses r JOIN survey_versions v ON v.id=r.definition_id WHERE r.id=?`,
        id
      ).first<{
        answers_json: string;
        definition_json: string;
        first_submitted_at: string;
        last_submitted_at: string;
        submission_count: number;
        locked_at: string | null;
      }>();
      if (result) await audit(actor, 'response.viewed', 'assignment', id, {}).run();
      return result;
    },
    async comments(actor: Audit, filter: AssignmentFilter, offset: number) {
      const w = where(filter);
      const data = await all<{
        id: string;
        survey_code: string;
        question_id: string;
        title: string;
        answer: string;
        submitted_at: string;
      }>(
        `SELECT a.id,s.code survey_code,x.key question_id,json_extract(question.value,'$.title') title,x.value answer,r.last_submitted_at submitted_at
          ${joins} JOIN survey_responses r ON r.id=a.id JOIN json_each(r.answers_json) x
          JOIN survey_versions d ON d.id=r.definition_id
          JOIN json_each(d.definition_json,'$.questions') question ON json_extract(question.value,'$.id')=x.key
          WHERE ?1 IS NOT NULL AND ${w.sql} AND json_extract(question.value,'$.type') IN ('short','long') AND x.type='text'
          ORDER BY r.last_submitted_at DESC,a.id,x.key LIMIT 51 OFFSET ?`,
        actor.now,
        ...w.params,
        offset
      );
      if (data.length)
        await audit(actor, 'response.viewed', 'responses', filter.survey || 'text-comments', {
          view: 'text-comments',
          count: Math.min(data.length, 50),
          survey: filter.survey || undefined,
          offset
        }).run();
      return data;
    },
    async statistics(now: string, filter: AssignmentFilter, distributions: boolean) {
      const w = where(filter);
      const results = await db.batch([
        q(
          `SELECT count(*) issued,count(a.first_opened_at) opened,count(a.submitted_at) submitted ${joins} WHERE ?1 IS NOT NULL AND ${w.sql}`,
          now,
          ...w.params
        ),
        ...(distributions
          ? [
              q(
                `SELECT s.code survey_code,j.key question_id,json_extract(question.value,'$.title') title,CAST(j.value AS INTEGER) score,count(*) count
          ${joins} JOIN survey_responses r ON r.id=a.id JOIN json_each(r.scores_json) j
          JOIN survey_versions d ON d.id=r.definition_id
          JOIN json_each(d.definition_json,'$.questions') question ON json_extract(question.value,'$.id')=j.key
          WHERE ?1 IS NOT NULL AND ${w.sql} GROUP BY s.code,j.key,json_extract(question.value,'$.title'),j.value`,
                now,
                ...w.params
              )
            ]
          : [])
      ]);
      return {
        ...(results[0].results[0] as { issued: number; opened: number; submitted: number }),
        ratings: (results[1]?.results || []) as {
          survey_code: string;
          title: string;
          question_id: string;
          score: number;
          count: number;
        }[]
      };
    },
    auditExport: (actor: Audit, surveyCode: string | undefined, mode: string, count: number) =>
      audit(actor, 'exported', surveyCode ? 'survey' : 'assignments', surveyCode || 'filtered', {
        mode,
        count
      }).run(),
    publicStatus: (now: string, survey: string, code: string) =>
      q(`SELECT ${publicLinkState} status ${publicJoins} WHERE ${access}`, now, survey, code)
        .first<SurveyLinkStatus>('status'),
    publicRow,
    async markOpened(now: string, survey: string, code: string) {
      const result = await q(
        `UPDATE survey_assignments SET first_opened_at=coalesce(first_opened_at,?1),last_opened_at=max(coalesce(last_opened_at,?1),?1),opened_count=opened_count+1
        WHERE id=(SELECT a.id ${joins} LEFT JOIN survey_responses r ON r.id=a.id WHERE ${access} AND ${open} AND r.locked_at IS NULL)`,
        now,
        survey,
        code
      ).run();
      return result.meta.changes > 0;
    },
    async submit(
      now: string,
      survey: string,
      code: string,
      key: string,
      payloadHash: string,
      answers: object,
      scores: object,
      contentId: string
    ) {
      const results = await db.batch([
        q(
          `INSERT INTO survey_response_revisions(response_id,revision,request_id,payload_hash,answers_json,scores_json,submitted_at,definition_id)
        SELECT a.id,coalesce(r.submission_count,0)+1,?4,?5,?6,?7,?1,?8 ${joins} LEFT JOIN survey_responses r ON r.id=a.id
        WHERE ${access} AND ${open} AND r.locked_at IS NULL AND s.current_version_id=?8
        ON CONFLICT(response_id,request_id) DO NOTHING RETURNING revision`,
          now,
          survey,
          code,
          key,
          payloadHash,
          JSON.stringify(answers),
          JSON.stringify(scores),
          contentId
        ),
        q(
          `SELECT x.payload_hash,x.revision,x.submitted_at,v.submission_policy FROM survey_response_revisions x JOIN survey_assignments a ON a.id=x.response_id
          JOIN surveys s ON s.id=a.survey_id JOIN survey_versions v ON v.id=x.definition_id LEFT JOIN survey_campaigns c ON c.id=a.campaign_id
          ${ownerJoins}
          WHERE ${access} AND x.request_id=?4 AND ${open}`,
          now,
          survey,
          code,
          key
        )
      ]);
      return results[1].results[0] as
        | {
            payload_hash: string;
            revision: number;
            submitted_at: string;
            submission_policy: SurveyPolicy;
          }
        | undefined;
    }
  };
}
