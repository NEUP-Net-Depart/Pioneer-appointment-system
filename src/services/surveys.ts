import type { StaffAccountDto } from '../../shared/staff-types.ts';
import type {
  PublicSurvey,
  SurveyAssignmentStatus,
  SurveyDefinition
} from '../../shared/surveys.ts';
import type {
  AssignmentFilter,
  Audit,
  CampaignRow,
  SurveyLinkStatus,
  SurveyRow,
  surveyRepository
} from '../db/surveys.ts';
import type { StaffContext } from './staff-platform/context.ts';
import type { staffPlatformService } from './staff-platform.ts';
import { CAMPUSES, statusLabels } from '../../shared/constants.ts';
import {
  surveyAssignmentStatuses,
  surveyNextCollectionStatus,
  surveyLinkMessage,
  surveyPermanentExpiry,
  validateSurveyAnswers
} from '../../shared/surveys.ts';
import {
  findSurveyPreview,
  randomSurveyId,
  surveyAnswerDigest,
  surveyCode,
  surveyPreviewId,
  validSurveyLink
} from '../modules/surveys/public.ts';
import {
  surveyDefinition,
  surveyExpiry,
  surveyIds,
  surveyText
} from '../modules/surveys/validation.ts';
import { campusId } from '../modules/authorization/scopes.ts';
import { validDate } from '../platform/time.ts';
import { requestId } from '../platform/contracts.ts';
import { fail, securityHeaders } from '../lib/http.ts';
import { csvLine } from '../lib/csv.ts';
import { readStoredContact } from '../lib/privacy.ts';

type Body = Record<string, unknown>;
type Query = Record<string, string | undefined>;
type Repository = ReturnType<typeof surveyRepository>;
type Staff = Pick<ReturnType<typeof staffPlatformService>, 'contextFor' | 'evaluate'>;
const unavailable: PublicSurvey = { state: 'unavailable' };
const changed = () => fail(409, '记录已变更或操作不适用，请刷新后重试');
const missing = () => fail(404, '未找到调查记录');
const confirm = (body: Body) => {
  if (body.confirmed !== true) fail(400, '请确认此操作');
};
const revision = (row: { revision: number }, body: Body) => {
  if (row.revision !== body.revision) changed();
};
const surveyDto = (row: SurveyRow) => ({
  id: row.id,
  code: row.code,
  name: row.name,
  status: row.status,
  revision: row.revision,
  definition: JSON.parse(row.definition_json ?? row.draft_json ?? 'null') as SurveyDefinition,
  pendingDefinition:
    row.definition_json && row.draft_json
      ? (JSON.parse(row.draft_json) as SurveyDefinition)
      : undefined
});
const campaignCampuses = (row: CampaignRow) => JSON.parse(row.campuses_json) as string[];
const collectionCampuses = (row: CampaignRow) => [
  ...campaignCampuses(row),
  ...(JSON.parse(row.record_campuses_json) as string[])
];
const collectionDto = (row: CampaignRow, allowed: readonly string[]) => ({
  configured: !!row.version_id,
  campuses: campaignCampuses(row),
  status: row.status,
  expires_at: row.expires_at,
  opened_at: row.opened_at,
  closed_at: row.closed_at,
  revision: row.revision,
  canManage: collectionCampuses(row).every((campus) => allowed.includes(campus))
});
const expiryFor = (body: Body, now: string) =>
  surveyExpiry(
    body.permanent === true || (body.permanent === undefined && body.expiresAt === undefined)
      ? surveyPermanentExpiry
      : body.expiresAt,
    now
  );

function page(raw: unknown) {
  if (raw === undefined || raw === '') return 0;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > 10000) fail(400, '分页参数无效');
  return value;
}
const paged = <T>(items: T[], offset: number) => ({
  items: items.slice(0, 50),
  next: items.length > 50 ? offset + 50 : null
});

function filter(campuses: string[], input: Body): AssignmentFilter {
  const requestedStatus = surveyText(input.status, '状态', 20, false);
  // Saved filters from older clients should still pick up the whole group.
  const status = (
    requestedStatus === 'expired'
      ? 'revoked'
      : requestedStatus === 'paused' || requestedStatus === 'closed'
        ? 'draft'
        : requestedStatus
  ) as SurveyAssignmentStatus | '';
  const from = surveyText(input.from, '开始日期', 10, false),
    to = surveyText(input.to, '结束日期', 10, false);
  if (
    (status && !surveyAssignmentStatuses.includes(status)) ||
    (from && !validDate(from)) ||
    (to && !validDate(to)) ||
    (from && to && from > to)
  )
    fail(400, '筛选条件无效');
  return {
    campuses,
    status: status || undefined,
    survey: surveyText(input.survey, '问卷', 6, false),
    appointment: surveyText(input.appointment, '工单编号', 128, false),
    from: from ? new Date(Date.parse(from + 'T00:00:00+08:00')).toISOString() : undefined,
    to: to ? new Date(Date.parse(to + 'T00:00:00+08:00') + 86400000).toISOString() : undefined
  };
}

async function retryCode<T>(column: string, operation: () => Promise<T>) {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (!String(error).concat(String(cause)).includes(`UNIQUE constraint failed: ${column}`))
        throw error;
    }
  }
  return fail(503, '暂时无法分配调查编号，请重试');
}

export function surveyService(
  repo: Repository,
  staff: Staff,
  encryptionKey: string,
  clock: () => Date
) {
  const now = () => clock().toISOString();
  const campusesFor = (context: StaffContext, permission: string): string[] =>
    CAMPUSES.filter(
      (campus) => staff.evaluate(context, permission, { campusId: campusId(campus) }).allowed
    );
  function requireCampuses(context: StaffContext, permission: string) {
    const campuses = campusesFor(context, permission);
    if (!campuses.length) fail(403, `缺少权限：${permission}`);
    return campuses;
  }
  function covers(allowed: readonly string[], actual: readonly string[]) {
    if (!actual.every((campus) => allowed.includes(campus))) fail(403, '没有管理该校区的调查权限');
  }
  const getSurvey = async (code: string) => (await repo.survey(code)) ?? missing();
  const getCollection = async (code: string) => (await repo.collection(code)) ?? missing();
  const getAssignment = async (id: string, campuses: readonly string[]) => {
    const row = await repo.assignment(now(), id);
    if (!row || !campuses.includes(row.campus)) return missing();
    return row;
  };
  async function checkAssignments(ids: string[], allowed: string[], writable = false) {
    const rows = await repo.assignmentScopes(ids);
    if (rows.length !== ids.length || rows.some((row) => !allowed.includes(row.campus)))
      return missing();
    if (writable && rows.some((row) => row.collection_status === 'archived')) changed();
  }
  async function selected(campuses: readonly string[], body: Body) {
    const ids = surveyIds(body.appointmentIds);
    const appointments = await repo.appointmentCampuses(ids);
    if (
      appointments.length !== ids.length ||
      appointments.some((row) => !campuses.includes(row.campus))
    )
      fail(400, '部分工单不存在或不在可操作校区');
    return appointments;
  }
  async function settings(campuses: string[], input: Body, timestamp: string) {
    const campaign = await getCollection(surveyText(input.survey, '问卷编号', 6));
    const scope = campaignCampuses(campaign);
    const allowed = campuses.filter((campus) => scope.includes(campus));
    if (!allowed.length) missing();
    const expires = campaign.expires_at;
    if (!campaign.version_id || !expires) fail(409, '请先保存问卷发放设置');
    if (!['draft', 'active', 'paused'].includes(campaign.status) || expires <= timestamp) changed();
    // Generating also opens the entire questionnaire, not only the selected campus.
    if (campaign.status !== 'active') covers(campuses, collectionCampuses(campaign));
    const version = await repo.version(campaign.version_id);
    if (!version || version.survey_status !== 'active') fail(409, '请先保存并启用问卷');
    return { campaign, version, allowed, expires };
  }
  const blockedState = (status: SurveyLinkStatus): PublicSurvey | null => {
    if (status === 'expired' || status === 'revoked' || status === 'closed' || status === 'paused')
      return { state: status };
    return status === 'ready' || status === 'opened' || status === 'submitted' ? null : unavailable;
  };

  return {
    async staff(actor: StaffAccountDto, trace: string) {
      const context = await staff.contextFor(actor);
      const audit = (): Audit => ({
        memberId: context.actor.memberId,
        account: actor.account,
        requestId: trace,
        now: now()
      });
      const read = () => requireCampuses(context, 'survey.read');
      const manage = () => requireCampuses(context, 'survey.manage');
      const templates = () => covers(manage(), CAMPUSES);
      return {
        async list() {
          const campuses = read();
          const [surveys, collections] = await Promise.all([
            repo.surveys(),
            repo.collections(campuses)
          ]);
          const manageCampuses = campusesFor(context, 'survey.manage');
          const bySurvey = new Map(
            collections.map((row) => [row.survey_id, collectionDto(row, manageCampuses)])
          );
          return {
            campuses,
            manageCampuses,
            responseCampuses: campusesFor(context, 'survey.response.read'),
            items: surveys.map((row) => ({
              ...surveyDto(row),
              collection: bySurvey.get(row.id) ?? null
            }))
          };
        },
        async create(body: Body) {
          templates();
          const name = surveyText(body.name, '内部名称', 120),
            definition: SurveyDefinition = {
              title: name,
              description: '回答仅用于维修服务回访与改进。',
              completionMessage: '感谢参与问卷。',
              policy: 'submit_once',
              questions: []
            };
          const id = crypto.randomUUID();
          const code = await retryCode('surveys.code', async () => {
            const code = surveyCode();
            await repo.createSurvey(audit(), id, code, name, definition);
            return code;
          });
          return surveyDto(await getSurvey(code));
        },
        async edit(code: string, body: Body) {
          templates();
          const row = await getSurvey(code);
          revision(row, body);
          if (
            !(await repo.editSurvey(
              audit(),
              row,
              crypto.randomUUID(),
              surveyText(body.name, '内部名称', 120),
              surveyDefinition(body.definition, true)
            ))
          )
            changed();
          return surveyDto(await getSurvey(code));
        },
        async previewLink(code: string) {
          read();
          const row = await repo.previewContent(code);
          if (!row) fail(404, '请先保存问卷内容');
          return { path: '/survey/' + code + '?preview=' + (await surveyPreviewId(row.id)) };
        },
        async remove(code: string, body: Body) {
          templates();
          confirm(body);
          const row = await getSurvey(code);
          if (body.id !== row.id) changed();
          revision(row, body);
          if (!(await repo.deleteSurvey(audit(), row))) changed();
          return { deleted: true };
        },
        async configureCollection(code: string, body: Body) {
          const allowed = manage(),
            row = await getCollection(code);
          covers(allowed, collectionCampuses(row));
          revision(row, body);
          if (
            (await getSurvey(code)).status === 'archived' ||
            !['draft', 'active', 'paused'].includes(row.status)
          )
            changed();
          const campuses = surveyIds(body.campuses, CAMPUSES.length);
          covers(allowed, campuses);
          const at = audit();
          if (!(await repo.configureCampaign(at, row, campuses, expiryFor(body, at.now))))
            fail(409, '无法保存配置。请先保存问卷内容；生成链接或开放后只可修改有效期。');
          return collectionDto(await getCollection(code), allowed);
        },
        async collectionStatus(code: string, body: Body) {
          const allowed = manage(),
            row = await getCollection(code);
          covers(allowed, collectionCampuses(row));
          confirm(body);
          revision(row, body);
          if (!row.version_id) fail(409, '请先保存问卷发放设置');
          const status = surveyNextCollectionStatus[row.status];
          if (
            !status ||
            status !== body.status ||
            !(await repo.campaignStatus(audit(), row, status))
          )
            changed();
          return collectionDto(await getCollection(code), allowed);
        },
        async appointments(query: Query) {
          let campuses: string[] = manage();
          if (query.survey) {
            const campaign = await getCollection(query.survey);
            const scope = campaignCampuses(campaign);
            campuses = campuses.filter((campus) => scope.includes(campus));
            if (!campuses.length) missing();
            if (!campaign.version_id) fail(409, '请先保存问卷发放设置');
          }
          const status = query.status ?? '';
          if (status && !Object.hasOwn(statusLabels, status)) fail(400, '工单状态无效');
          const offset = page(query.offset);
          return paged(
            await repo.appointments(
              campuses,
              status,
              surveyText(query.search, '工单编号', 128, false),
              offset
            ),
            offset
          );
        },
        async assignments(query: Query) {
          const scope = filter(read(), query),
            offset = page(query.offset);
          return paged(await repo.assignments(now(), scope, offset), offset);
        },
        async preview(body: Body) {
          const at = now(),
            { campaign, version, allowed } = await settings(manage(), body, at);
          const appointments = await selected(allowed, body);
          const duplicates = await repo.duplicates(
            at,
            version.survey_id,
            appointments.map((row) => row.id),
            campaign.id
          );
          return { count: appointments.length, sample: appointments.slice(0, 5), duplicates };
        },
        async generate(body: Body) {
          confirm(body);
          const at = audit(),
            managedCampuses = manage(),
            { campaign, version, allowed, expires } = await settings(managedCampuses, body, at.now);
          const appointments = await selected(allowed, body);
          const strategy = body.strategy ?? 'reuse';
          if (strategy !== 'reuse' && strategy !== 'replace' && strategy !== 'new')
            fail(400, '重复下发策略无效');
          const issued =
            (await retryCode('survey_reserved_short_codes.code', async () => {
              const candidates = appointments.map((row) => ({
                id: crypto.randomUUID(),
                code: randomSurveyId(),
                appointment: row.id
              }));
              return repo.generate(
                at,
                version,
                candidates,
                campaign,
                expires,
                strategy,
                allowed,
                managedCampuses
              );
            })) ?? changed();
          const issuedIds = new Set(issued.map((entry) => entry.appointment_id));
          const skipped = appointments.filter((row) => !issuedIds.has(row.id));
          const existing = skipped.length
            ? await repo.duplicates(
                at.now,
                version.survey_id,
                skipped.map((row) => row.id),
                campaign.id
              )
            : [];
          const existingIds = new Set(existing.map((entry) => entry.appointment_id));
          if (skipped.some((row) => !existingIds.has(row.id))) changed();
          return { created: issued, reused: existing, skipped: skipped.length };
        },
        async revoke(body: Body, id?: string) {
          const allowed = manage();
          confirm(body);
          const campaign = body.survey
            ? await getCollection(surveyText(body.survey, '问卷编号', 6))
            : null;
          if (campaign?.status === 'archived') changed();
          if (campaign) covers(allowed, collectionCampuses(campaign));
          const ids = id
            ? [id]
            : body.ids === undefined && campaign
              ? null
              : surveyIds(body.ids, 50);
          if (ids) await checkAssignments(ids, allowed, true);
          const reason = surveyText(body.reason, '失效原因', 200, false) || 'manual';
          if (reason === 'campaign_closed' || reason === 'replaced')
            fail(400, '失效原因不能使用系统保留值');
          const expected = id && body.revision !== undefined ? Number(body.revision) : null;
          if (expected !== null && (!Number.isSafeInteger(expected) || expected < 0))
            fail(400, '记录版本无效');
          const count = await repo.revoke(
            audit(),
            allowed,
            ids,
            campaign?.survey_id ?? null,
            !id,
            reason,
            expected
          );
          if (!count && expected !== null) changed();
          return { count };
        },
        async regenerate(id: string, body: Body) {
          confirm(body);
          const row = await getAssignment(id, manage());
          revision(row, body);
          const at = audit();
          const expires = (await getCollection(row.survey_code)).expires_at ?? row.expires_at;
          if (!Number.isFinite(Date.parse(expires)) || expires <= at.now)
            fail(409, '请先在问卷设置中延长有效期');
          if (
            !(await retryCode('survey_reserved_short_codes.code', async () =>
              repo.rotate(at, row, randomSurveyId(), expires)
            ))
          )
            changed();
          return getAssignment(id, manage());
        },
        async statistics(query: Query, analytics: boolean) {
          const allowed = analytics ? requireCampuses(context, 'survey.analytics.read') : read();
          return repo.statistics(now(), filter(allowed, query), analytics);
        },
        async detail(id: string) {
          await getAssignment(id, requireCampuses(context, 'survey.response.read'));
          const row = await repo.detail(audit(), id);
          if (!row) return missing();
          const { answers_json, definition_json, ...meta } = row;
          return {
            ...meta,
            answers: JSON.parse(answers_json),
            definition: JSON.parse(definition_json)
          };
        },
        async comments(query: Query) {
          const scope = filter(requireCampuses(context, 'survey.response.read'), query),
            offset = page(query.offset);
          return paged(await repo.comments(audit(), scope, offset), offset);
        },
        async export(body: Body, origin: string) {
          let allowed = requireCampuses(context, 'survey.export');
          confirm(body);
          const mode = body.mode ?? 'mailing';
          if (mode !== 'mailing' && mode !== 'responses') fail(400, '导出类型无效');
          if (mode === 'responses') {
            const responseCampuses = requireCampuses(context, 'survey.response.read');
            allowed = allowed.filter((campus) => responseCampuses.includes(campus));
            if (!allowed.length) fail(403, '没有同时具备导出与回答查看权限的校区');
          }
          const at = audit(),
            scope = filter(allowed, body),
            ids = body.ids === undefined ? null : surveyIds(body.ids, 50);
          if (ids) await checkAssignments(ids, allowed);
          const rows = await repo.exportRows(at.now, scope, ids, mode === 'responses');
          if (rows.length > 2000) fail(400, '导出上限为 2000 条，请缩小筛选范围');
          const data =
            mode === 'responses'
              ? rows.map((row) => [
                  row.id,
                  row.survey_code,
                  row.submitted_at,
                  row.answers_json,
                  row.questions
                ])
              : await Promise.all(
                  rows.map(async (row) => {
                    const [email, phone, contact, social] = await Promise.all(
                      [row.email, row.phone, row.contact_value, row.social].map((value) =>
                        readStoredContact(value, encryptionKey).then((text) => text.trim())
                      )
                    );
                    // Older appointments may only have a labelled social contact.
                    const qq =
                      (row.contact_type === 'qq' && contact) ||
                      social.match(/^QQ\s*[:：]\s*(.+)$/i)?.[1];
                    const wechat =
                      (row.contact_type === 'wechat' && contact) ||
                      social.match(/^微信\s*[:：]\s*(.+)$/)?.[1];
                    return [
                      row.name,
                      row.appointment_id,
                      qq,
                      email,
                      wechat,
                      phone,
                      `${origin}/survey/${row.survey_code}?id=${row.public_id}`,
                      row.expires_at,
                      row.survey_name
                    ];
                  })
                );
          const head =
            mode === 'responses'
              ? ['调查记录号', '问卷编号', '提交时间（UTC）', '当前答案 JSON', '问卷定义 JSON']
              : [
                  '姓名',
                  '预约编号',
                  'QQ',
                  '邮箱',
                  '微信',
                  '手机号',
                  '调查链接',
                  '有效期（UTC）',
                  '问卷名称'
                ];
          await repo.auditExport(at, scope.survey, mode, rows.length);
          return new Response(
            String.fromCharCode(0xfeff) + csvLine(head) + data.map(csvLine).join(''),
            {
              headers: {
                ...securityHeaders,
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': `attachment; filename="survey-${mode}.csv"`
              }
            }
          );
        }
      };
    },
    async loadPreview(code: string, preview: string): Promise<PublicSurvey> {
      const row = await findSurveyPreview(repo, code, preview);
      if (!row) fail(404, surveyLinkMessage, 'SURVEY_UNAVAILABLE');
      return {
        state: 'fillable',
        contentId: row.content_id,
        definition: JSON.parse(row.definition_json) as SurveyDefinition,
        answers: {},
        submitted: false
      };
    },
    async load(survey: string, id: string): Promise<PublicSurvey> {
      if (!validSurveyLink(survey, id)) return unavailable;
      const row = await repo.publicRow(now(), survey, id);
      if (!row) return unavailable;
      const status = blockedState(row.status);
      if (status) return status;
      if (row.locked_at) return { state: 'locked', completionMessage: row.completion_message };
      if (!(await repo.markOpened(now(), survey, id))) return unavailable;
      const definition = JSON.parse(row.definition_json) as SurveyDefinition;
      return {
        state: 'fillable',
        contentId: row.content_id,
        definition,
        answers: row.answers_json
          ? validateSurveyAnswers(definition.questions, JSON.parse(row.answers_json)).answers
          : {},
        submitted: !!row.submitted_at
      };
    },
    async submit(survey: string, id: string, idempotencyKey: string, body: Body) {
      if (!validSurveyLink(survey, id)) fail(404, surveyLinkMessage, 'SURVEY_UNAVAILABLE');
      const row = await repo.publicRow(now(), survey, id);
      if (!row || blockedState(row.status)) fail(404, surveyLinkMessage, 'SURVEY_UNAVAILABLE');
      if (!row.locked_at && body.contentId !== undefined && body.contentId !== row.content_id)
        fail(409, '问卷内容已更新，请刷新后重新检查回答。', 'SURVEY_CHANGED');
      const key = requestId(idempotencyKey);
      if (!key) fail(400, '缺少有效的提交请求编号');
      const definition = JSON.parse(row.definition_json) as SurveyDefinition;
      const { fields, answers, scores } = validateSurveyAnswers(definition.questions, body.answers);
      if (Object.keys(fields).length) {
        if (row.locked_at) fail(409, surveyLinkMessage, 'SURVEY_LOCKED');
        fail(400, '请检查填写内容', 'VALIDATION_ERROR', fields);
      }
      const payloadHash = await surveyAnswerDigest(answers);
      const receipt = await repo.submit(
        now(),
        survey,
        id,
        key,
        payloadHash,
        answers,
        scores,
        row.content_id
      );
      if (!receipt) {
        const latest = await repo.publicRow(now(), survey, id);
        if (latest?.locked_at && !blockedState(latest.status))
          fail(409, surveyLinkMessage, 'SURVEY_LOCKED');
        if (latest && !blockedState(latest.status) && latest.content_id !== row.content_id)
          fail(409, '问卷内容已更新，请刷新后重新检查回答。', 'SURVEY_CHANGED');
        fail(404, surveyLinkMessage, 'SURVEY_UNAVAILABLE');
      }
      if (receipt.payload_hash !== payloadHash)
        fail(409, '请求编号已用于其他答案，请重新提交', 'REQUEST_CONFLICT');
      return {
        locked: receipt.submission_policy === 'submit_once',
        completionMessage: definition.completionMessage,
        submittedAt: receipt.submitted_at
      };
    }
  };
}
