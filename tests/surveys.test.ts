import type { SurveyDefinition } from '../shared/surveys.ts';
import type {
  SurveyAssignment,
  SurveyCollectionSettings,
  SurveyStats,
  SurveyTemplate
} from '../frontend/staff-react/survey-types.ts';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { database, seedAppointment, seedStaff, testEnvironment } from './helpers/database.ts';
import { present } from './helpers/present.ts';
import { handleRequest } from '../src/app.ts';
import { surveyRepository } from '../src/db/surveys.ts';
import { userRepository } from '../src/db/users.ts';
import { signToken } from '../src/lib/jwt.ts';
import { verifyStaffSchema } from '../src/db/staff-readiness.ts';
import { randomSurveyId, surveyCode } from '../src/modules/surveys/public.ts';
import { surveyDefinition } from '../src/modules/surveys/validation.ts';
import { surveyLinkShowsNotFound, surveyPermanentExpiry, validateSurveyAnswers } from '../shared/surveys.ts';
import { encryptText } from '../src/lib/privacy.ts';

const start = new Date('2026-11-06T10:00:00.000Z');
const definition: SurveyDefinition = {
  title: '维修服务评价',
  description: '服务回访',
  completionMessage: '谢谢',
  policy: 'replace_latest',
  questions: [
    {
      id: 'rating',
      title: '您对本次服务打几分？',
      type: 'rating',
      required: true,
      options: [],
      help: ''
    },
    { id: 'comment', title: '还有什么建议？', type: 'long', required: false, options: [], help: '' }
  ]
};

async function fixture(t: TestContext, before?: string) {
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const db = database('migrations', before);
  t.after(() => db.sqlite.close());
  for (const member of ['20261001', '20261002', '20261003']) seedStaff(db, member);
  db.sqlite.exec(`INSERT INTO staff_campus_grants VALUES('20261001','浑南');
    INSERT INTO member_roles(id,member_id,role_id,effective_from) VALUES('survey-admin','member-20261001','role-superadmin','2026-01-01');
    INSERT INTO roles(id,code,name,created_at,updated_at) VALUES('survey-manager','survey-manager','调查管理员','2026-01-01','2026-01-01');
    INSERT INTO role_grants(id,role_id,permission_code,scope_spec) VALUES('survey-manager-grant','survey-manager','survey.manage','{"campuses":"bound"}');
    INSERT INTO member_roles(id,member_id,role_id,effective_from) VALUES('survey-manager-bound','member-20261003','survey-manager','2026-01-01');`);
  const env = testEnvironment(db),
    users = userRepository(db);
  seedAppointment(db, {
    id: 'repair-private-1',
    status: 'completed',
    name: '@张三',
    email: await encryptText('customer@example.test', env.PII_ENCRYPTION_KEY),
    repair_note: '内部备注'
  });
  seedAppointment(db, { id: 'repair-2', status: 'cancelled', campus: '浑南' });
  seedAppointment(db, { id: 'repair-3', status: 'booked' });
  let ip = 0;
  async function send(path: string, method: string, body?: object, headers?: HeadersInit) {
    const h = new Headers(headers);
    h.set('CF-Connecting-IP', 'test-client-' + ++ip);
    if (body) h.set('Content-Type', 'application/json');
    return handleRequest(
      new Request('https://app.test/api/' + path, {
        method,
        headers: h,
        ...(body ? { body: JSON.stringify(body) } : {})
      }),
      env
    );
  }
  async function api(
    path: string,
    body?: object,
    method = body ? 'POST' : 'GET',
    account = '20261001'
  ) {
    const actor = present(await users.find(account));
    return send(path, method, body, {
      Authorization: 'Bearer ' + signToken(actor, env.JWT_SECRET)
    });
  }
  async function ok<T>(response: Response) {
    const body = await response.text();
    assert.ok(response.ok, String(response.status) + ': ' + body);
    return JSON.parse(body) as T;
  }
  async function saveSurvey(form = definition, name = '问卷') {
    const item = await ok<SurveyTemplate>(await api('surveys', { name }));
    return ok<SurveyTemplate>(
      await api(
        'surveys/' + item.code,
        { name, definition: form, revision: item.revision },
        'PATCH'
      )
    );
  }
  async function list() {
    return (await ok<{ items: SurveyTemplate[] }>(await api('surveys'))).items;
  }
  async function configure(survey: SurveyTemplate, expiresAt?: string) {
    return ok<SurveyCollectionSettings>(
      await api(
        'surveys/' + survey.code + '/settings',
        {
          campuses: ['南湖', '浑南'],
          revision: 0,
          expiresAt
        },
        'PATCH'
      )
    );
  }
  async function transition(survey: string, collection: SurveyCollectionSettings, status: string) {
    return ok<SurveyCollectionSettings>(
      await api(
        'surveys/' + survey + '/status',
        {
          confirmed: true,
          status,
          revision: collection.revision
        },
        'PATCH'
      )
    );
  }
  const open = (survey: string, collection: SurveyCollectionSettings) =>
    transition(survey, collection, 'active');
  async function issue(survey: string, appointments: string[], rest: Record<string, unknown> = {}) {
    return ok<{
      created: { id: string; appointment_id: string }[];
      skipped: number;
      reused: { id: string }[];
    }>(
      await api('survey-assignments', {
        survey,
        appointmentIds: appointments,
        confirmed: true,
        ...rest
      })
    );
  }
  async function exportCsv(body: object, account?: string) {
    const response = await api(
      'survey-assignments/export',
      { ...body, confirmed: true },
      'POST',
      account
    );
    const bytes = new Uint8Array(await response.arrayBuffer());
    const csv = new TextDecoder().decode(bytes);
    assert.ok(response.ok, String(response.status) + ': ' + csv);
    assert.deepEqual([...bytes.slice(0, 3)], [239, 187, 191]);
    return {
      csv,
      links: [
        ...csv.matchAll(
          /https:\/\/app[.]test\/survey\/([0-9]{6})[?]id=([0-9a-z]{6}|[a-f0-9]{32})(?=")/g
        )
      ].map(([, survey, assignment]) => ({ survey, assignment }))
    };
  }
  type Link = Awaited<ReturnType<typeof exportCsv>>['links'][number];
  const load = (link: Link) =>
    send('surveys/' + link.survey + '/public?id=' + link.assignment, 'GET');
  const submit = (
    link: Link,
    answers: object,
    key = crypto.randomUUID() as string,
    contentId?: string
  ) =>
    send(
      'surveys/' + link.survey + '/public/responses?id=' + link.assignment,
      'POST',
      { answers, contentId },
      { 'Idempotency-Key': key }
    );
  return {
    db,
    env,
    api,
    ok,
    saveSurvey,
    list,
    configure,
    open,
    transition,
    issue,
    exportCsv,
    load,
    submit
  };
}

test('staff records and filters group invalid and non-open links without changing public access', async (t) => {
  const { db, api, ok, saveSurvey, configure, transition, list, issue, exportCsv, load, submit } =
    await fixture(t);
  const survey = await saveSurvey();
  await configure(survey);
  const orders = ['ready', 'pending', 'submitted', 'expired', 'revoked', 'stopped'];
  for (const id of orders) seedAppointment(db, { id, status: 'cancelled' });
  const { created } = await issue(survey.code, orders);
  const recordId = (name: string) => present(created.find((row) => row.appointment_id === name)).id;
  const link = async (name: string) =>
    present((await exportCsv({ ids: [recordId(name)] })).links[0]);
  const pending = await link('pending');
  const expired = await link('expired');
  const revoked = await link('revoked');
  const stopped = await link('stopped');
  const repo = surveyRepository(db);
  const pageStatus = (link: typeof pending) =>
    repo.publicStatus(start.toISOString(), link.survey, link.assignment);
  assert.equal(await pageStatus(await link('ready')), 'ready');
  await ok(await load(pending));
  await ok(await submit(await link('submitted'), { rating: 5 }));
  await ok(await api('survey-assignments/' + recordId('revoked') + '/revoke', { confirmed: true }));
  db.sqlite
    .prepare('UPDATE survey_assignments SET expires_at=? WHERE id=?')
    .run(start.toISOString(), recordId('expired'));
  db.sqlite
    .prepare(
      "UPDATE survey_assignments SET revoked_at=?,revoke_reason='campaign_closed' WHERE id=?"
    )
    .run(start.toISOString(), recordId('stopped'));

  const records = async (status: string, orders: string[], canonical = status) => {
    const { items } = await ok<{ items: SurveyAssignment[] }>(
      await api('survey-assignments?survey=' + survey.code + '&status=' + status)
    );
    assert.deepEqual(items.map((row) => row.id).sort(), orders.map(recordId).sort());
    assert.ok(items.every((row) => row.status === canonical));
  };
  await records('ready', ['ready']);
  await records('opened', ['pending']);
  await records('submitted', ['submitted']);
  const invalid = ['expired', 'revoked'];
  await records('revoked', invalid);
  await records('expired', invalid, 'revoked');
  const stats = await ok<SurveyStats>(await api('survey-responses?status=revoked'));
  assert.equal(stats.issued, 2);
  for (const [blockedLink, state] of [
    [expired, 'expired'],
    [revoked, 'revoked'],
    [stopped, 'closed']
  ] as const) {
    const status = present(await pageStatus(blockedLink));
    assert.equal(status, state);
    assert.equal(surveyLinkShowsNotFound(status), state !== 'closed');
    assert.deepEqual(await ok(await load(blockedLink)), { state });
    assert.equal((await submit(blockedLink, { rating: 5 })).status, 404);
  }

  const collection = present((await list())[0].collection);
  await records('draft', ['stopped']);
  await transition(survey.code, collection, 'paused');
  const nonOpen = ['ready', 'pending', 'stopped'];
  for (const status of ['draft', 'paused', 'closed']) await records(status, nonOpen, 'draft');
  await records('revoked', invalid);
  await records('submitted', ['submitted']);
  const pausedStatus = present(await pageStatus(pending));
  assert.equal(pausedStatus, 'paused');
  assert.equal(surveyLinkShowsNotFound(pausedStatus), true);
  assert.deepEqual(await ok(await load(pending)), { state: 'paused' });
  assert.equal((await submit(pending, { rating: 5 })).status, 404);
  const exportResult = await exportCsv({ survey: survey.code, status: 'draft' });
  assert.equal(exportResult.links.length, 2); // Paused links can be exported; stopped ones cannot.

  for (const status of ['draft', 'closed']) {
    db.sqlite.prepare('UPDATE survey_campaigns SET status=?').run(status);
    await records('draft', status === 'closed' ? [...nonOpen, 'expired'] : nonOpen);
    assert.deepEqual(await ok(await load(pending)), {
      state: status === 'draft' ? 'unavailable' : 'closed'
    });
    assert.equal((await submit(pending, { rating: 5 })).status, 404);
  }
});

test('preview links read saved content without recording or limiting visits', async (t) => {
  const { db, env, api, ok, saveSurvey, configure, issue, transition, list, exportCsv } = await fixture(t);
  const survey = await saveSurvey();
  const linkEndpoint = 'surveys/' + survey.code + '/preview-link';
  const anonymous = (path: string, method = 'GET') =>
    handleRequest(new Request('https://app.test' + path, {
      method,
      headers: { 'CF-Connecting-IP': 'preview-client' }
    }), env);
  assert.equal((await anonymous('/api/' + linkEndpoint)).status, 401);
  const link = await ok<{ path: string }>(await api(linkEndpoint));
  assert.match(link.path, /^\/survey\/[0-9]{6}\?preview=p-[a-f0-9]{32}$/);
  assert.deepEqual(await ok(await api(linkEndpoint)), link);
  const previewId = present(new URL(link.path, 'https://app.test').searchParams.get('preview'));
  const publicPath = '/api/surveys/' + survey.code + '/public';
  const preview = publicPath + '/preview?preview=' + previewId;
  const previewData = await ok(await anonymous(preview));
  assert.deepEqual(previewData, {
    state: 'fillable',
    contentId: db.sqlite.prepare('SELECT current_version_id FROM surveys WHERE id=?').get(survey.id)?.current_version_id,
    definition,
    answers: {},
    submitted: false
  });
  await configure(survey);
  const { created: [assignment] } = await issue(survey.code, ['repair-private-1']);
  const { links: [recipient] } = await exportCsv({ ids: [assignment.id] });
  await transition(survey.code, present((await list())[0].collection), 'paused');
  const limits = () => db.sqlite.prepare('SELECT * FROM rate_limits ORDER BY key').all();
  const before = limits();
  for (let i = 0; i < 65; i++) assert.deepEqual(await ok(await anonymous(preview)), previewData);
  assert.deepEqual(limits(), before);
  assert.equal((await anonymous(preview, 'POST')).status, 404);
  assert.equal((await anonymous(publicPath + '/preview?preview=' + recipient.assignment)).status, 404);
  const mismatched = survey.code === '000000' ? '111111' : '000000';
  assert.equal((await anonymous(preview.replace(survey.code, mismatched))).status, 404);
  assert.equal(db.sqlite.prepare('SELECT opened_count FROM survey_assignments WHERE id=?').get(assignment.id)?.opened_count, 0);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS total FROM survey_responses').get()?.total, 0);

  const updated = await ok<SurveyTemplate>(await api('surveys/' + survey.code, {
    name: survey.name,
    revision: survey.revision,
    definition: { ...definition, title: '最新预览内容' }
  }, 'PATCH'));
  assert.equal((await ok<{ definition: SurveyDefinition }>(await anonymous(preview))).definition.title, '最新预览内容');
  await ok(await api('surveys/' + survey.code, { id: survey.id, revision: updated.revision, confirmed: true }, 'DELETE'));
  assert.equal((await anonymous(preview)).status, 404);
});

test('mailing CSV exports appointment IDs and separates contact methods, leaving missing values empty', async (t) => {
  const { db, env, saveSurvey, configure, issue, exportCsv } = await fixture(t);
  const encrypted = (value: string) => encryptText(value, env.PII_ENCRYPTION_KEY);
  const rows = [
    {
      id: 'mailing-qq',
      name: 'QQ 用户',
      contact_type: 'qq',
      contact_value: await encrypted('123456789'),
      social: await encrypted('QQ：987654321'),
      email: await encrypted('mailing@example.test'),
      phone: await encrypted('13800000000')
    },
    {
      id: 'mailing-wechat',
      name: '微信用户',
      contact_type: 'wechat',
      contact_value: await encrypted('wechat-id')
    },
    { id: 'mailing-legacy', name: '历史用户', social: await encrypted('微信: old-wechat') },
    { id: 'mailing-empty', name: '未填写用户' }
  ];
  for (const row of rows) seedAppointment(db, { ...row, status: 'cancelled' });
  const survey = await saveSurvey();
  await configure(survey);
  await issue(survey.code, rows.map((row) => row.id));
  const { csv, links } = await exportCsv({ survey: survey.code });
  const [header, ...data] = csv.trimEnd().split('\r\n');
  assert.equal(header, '"姓名","预约编号","QQ","邮箱","微信","手机号","调查链接","有效期（UTC）","问卷名称"');
  assert.deepEqual(
    data.map((row) => row.split(',').slice(0, 6).join(',')).sort(),
    [
      '"QQ 用户","mailing-qq","123456789","mailing@example.test","","13800000000"',
      '"微信用户","mailing-wechat","","","wechat-id",""',
      '"历史用户","mailing-legacy","","","old-wechat",""',
      '"未填写用户","mailing-empty","","","",""'
    ].sort()
  );
  assert.equal(links.length, rows.length);
  assert.doesNotMatch(csv, /enc\$|private-contact|987654321/);
});

test('existing links use the latest saved content and historical answers keep their original wording', async (t) => {
  const {
    db,
    api,
    ok,
    saveSurvey,
    configure,
    open,
    transition,
    issue,
    exportCsv,
    load,
    submit,
    list
  } = await fixture(t);
  await verifyStaffSchema(db);
  const survey = await saveSurvey();
  assert.match(survey.code, /^[0-9]{6}$/);
  const collection = await open(survey.code, await configure(survey));
  const [record] = (await issue(survey.code, ['repair-private-1'])).created;
  const {
    csv,
    links: [link]
  } = await exportCsv({ ids: [record.id], mode: 'mailing' });
  assert.ok(link);
  assert.match(link.assignment, /^[0-9a-z]{6}$/);
  assert.match(csv, /调查链接/);
  assert.equal(
    (await api('survey-assignments/export', { mode: 'platform', confirmed: true })).status,
    400
  );
  assert.match(csv, /'@张三/);
  assert.match(csv, /customer@example[.]test/);
  assert.match(csv, /"repair-private-1"/);
  assert.doesNotMatch(csv, /内部备注|private-contact/);
  assert.deepEqual((await exportCsv({ ids: [record.id] })).links[0], link);
  assert.equal(
    db.sqlite
      .prepare('SELECT appointment_id FROM survey_assignments WHERE short_code=?')
      .get(link.assignment)?.appointment_id,
    'repair-private-1'
  );
  const otherSurvey = await saveSurvey(definition, '另一份问卷');
  for (const invalid of [
    { ...link, assignment: '' },
    { ...link, assignment: record.id.replaceAll('-', '') },
    { ...link, survey: otherSurvey.code }
  ]) {
    assert.deepEqual(await ok(await load(invalid)), { state: 'unavailable' });
    assert.equal((await submit(invalid, { rating: 5 })).status, 404);
  }
  const loaded = await ok<{ state: string; contentId: string; definition: SurveyDefinition }>(
    await load(link)
  );
  assert.equal(loaded.state, 'fillable');
  assert.equal(loaded.definition.title, definition.title);
  assert.doesNotMatch(JSON.stringify(loaded), /repair-private|内部备注|customer@|张三/);
  assert.ok(!JSON.stringify(loaded).includes(link.assignment));
  assert.equal((await submit(link, { rating: 0 })).status, 400);
  const key = 'test-first-submission';
  const first = await ok(await submit(link, { rating: 2, comment: '旧意见' }, key));
  assert.deepEqual(await ok(await submit(link, { rating: 2, comment: '旧意见' }, key)), first);
  assert.equal((await submit(link, { rating: 3 }, key)).status, 409);
  await ok(await submit(link, { rating: 5, comment: '新意见' }));
  const reopened = await ok<{ answers: object }>(await load(link));
  assert.deepEqual(reopened.answers, { rating: 5, comment: '新意见' });
  const stats = await ok<SurveyStats>(
    await api('survey-responses?analytics=1&survey=' + survey.code)
  );
  assert.deepEqual([stats.issued, stats.opened, stats.submitted], [1, 1, 1]);
  assert.deepEqual(
    stats.ratings.map((row) => [row.score, row.count]),
    [[5, 1]]
  );
  const comments = await ok<{ items: { answer: string }[] }>(
    await api('survey-responses/comments?survey=' + survey.code)
  );
  assert.deepEqual(
    comments.items.map((row) => row.answer),
    ['新意见']
  );
  const detail = await ok<{ submission_count: number }>(await api('survey-responses/' + record.id));
  assert.equal(detail.submission_count, 2);
  const responseCsv = (await exportCsv({ ids: [record.id], mode: 'responses' })).csv;
  assert.match(responseCsv, /新意见/);
  assert.doesNotMatch(responseCsv, /旧意见|customer@|repair-private-1|手机号|\/survey\//);
  assert.ok(!responseCsv.includes(link.assignment));
  assert.ok(!JSON.stringify(comments).includes(link.assignment));
  const permissions = (account?: string) =>
    api('surveys', undefined, 'GET', account).then(ok<{ responseCampuses: string[] }>);
  assert.ok((await permissions()).responseCampuses.includes('南湖'));
  for (const account of ['20261002', '20261003']) {
    assert.deepEqual((await permissions(account)).responseCampuses, []);
    assert.equal((await api('survey-responses', undefined, 'GET', account)).status, 200);
    for (const path of [
      'survey-responses?analytics=1',
      'survey-responses/comments',
      'survey-responses/' + record.id
    ])
      assert.equal((await api(path, undefined, 'GET', account)).status, 403);
    assert.equal(
      (await api('survey-assignments/export', { confirmed: true }, 'POST', account)).status,
      403
    );
    assert.equal((await api('surveys', { name: '越权', definition }, 'POST', account)).status, 403);
  }
  const staffRecords = await ok<{ items: SurveyAssignment[] }>(
    await api('survey-assignments', undefined, 'GET', '20261002')
  );
  assert.ok(staffRecords.items.some((item) => item.id === record.id));
  assert.ok(!JSON.stringify(staffRecords).includes(link.assignment));
  assert.equal(
    (
      await api(
        'survey-assignments/' + record.id + '/revoke',
        { confirmed: true },
        'POST',
        '20261002'
      )
    ).status,
    403
  );
  const revised = {
    ...definition,
    title: '新标题',
    policy: 'submit_once',
    questions: [{ ...definition.questions[0], title: '新的评分题' }]
  };
  const edit = await ok<SurveyTemplate>(
    await api(
      'surveys/' + survey.code,
      { name: survey.name, definition: revised, revision: survey.revision },
      'PATCH'
    )
  );
  assert.equal(edit.definition.title, revised.title);
  const current = await ok<{ contentId: string; definition: SurveyDefinition; answers: object }>(
    await load(link)
  );
  assert.equal(current.definition.title, revised.title);
  assert.deepEqual(current.answers, { rating: 5 });
  const stale = await submit(link, { rating: 4 }, 'stale-submission', loaded.contentId);
  assert.equal(stale.status, 409);
  assert.equal(((await stale.json()) as { code: string }).code, 'SURVEY_CHANGED');
  const oldAnswer = await ok<{ definition: SurveyDefinition; answers: object }>(
    await api('survey-responses/' + record.id)
  );
  assert.equal(oldAnswer.definition.questions[0].title, definition.questions[0].title);
  assert.deepEqual(oldAnswer.answers, { rating: 5, comment: '新意见' });
  const newLink = (
    await exportCsv({ ids: [(await issue(survey.code, ['repair-3'])).created[0].id] })
  ).links[0];
  assert.equal(
    (await ok<{ definition: SurveyDefinition }>(await load(newLink))).definition.title,
    revised.title
  );
  const replacement = await ok<{ locked: boolean }>(
    await submit(newLink, { rating: 3 }, 'latest-submission', current.contentId)
  );
  assert.ok(replacement.locked);
  const afterStats = await ok<SurveyStats>(
    await api('survey-responses?analytics=1&survey=' + survey.code)
  );
  assert.deepEqual(
    new Set(afterStats.ratings.map((row) => row.title)),
    new Set([definition.questions[0].title, '新的评分题'])
  );
  const paused = await transition(survey.code, collection, 'paused');
  assert.deepEqual(await ok(await load(link)), { state: 'paused' });
  const after = present((await list()).find((row) => row.code === survey.code));
  assert.equal(after.collection?.status, 'paused');
  await open(survey.code, paused);
  assert.deepEqual((await ok<{ answers: object }>(await load(link))).answers, { rating: 5 });
  const audit = db.sqlite
    .prepare(
      "SELECT action,source_ref,after_json,request_id FROM audit_events WHERE action LIKE 'survey.%'"
    )
    .all();
  for (const action of [
    'survey.created',
    'survey.enabled',
    'survey.edited',
    'survey.campaign.paused',
    'survey.campaign.resumed',
    'survey.assignment.created',
    'survey.exported',
    'survey.response.viewed'
  ])
    assert.ok(
      audit.some((row) => row.action === action),
      action
    );
  assert.doesNotMatch(JSON.stringify(audit), /旧意见|新意见|customer@|\/survey\//);
  assert.ok(!JSON.stringify(audit).includes(link.assignment));
});

test('deleting a questionnaire removes its links and every answer, but keeps orders and other questionnaires', async (t) => {
  const { db, api, ok, list, saveSurvey, configure, open, issue, exportCsv, load, submit } =
    await fixture(t);
  const survey = await saveSurvey();
  const other = await saveSurvey(definition, '保留问卷');
  await open(survey.code, await configure(survey));
  await open(other.code, await configure(other));
  const linksFor = async (code: string, orders: string[]) => {
    const records = (await issue(code, orders)).created;
    const { links } = await exportCsv({ ids: records.map((item) => item.id) });
    return { records, links };
  };
  const {
    records,
    links: [first, second]
  } = await linksFor(survey.code, ['repair-2', 'repair-3']);
  const {
    links: [keep]
  } = await linksFor(other.code, ['repair-2']);
  await ok(await submit(first, { rating: 1, comment: '不应写入审计的回答' }));
  await ok(await submit(first, { rating: 4 }));
  await ok(await submit(keep, { rating: 5 }));

  const path = 'surveys/' + survey.code;
  const body = { id: survey.id, revision: survey.revision, confirmed: true };
  for (const account of ['20261002', '20261003'])
    assert.equal((await api(path, body, 'DELETE', account)).status, 403);
  assert.equal((await api(path, { ...body, confirmed: false }, 'DELETE')).status, 400);
  assert.equal((await api(path, { ...body, id: other.id }, 'DELETE')).status, 409);
  assert.equal((await api(path, { ...body, revision: survey.revision - 1 }, 'DELETE')).status, 409);

  db.sqlite.exec(`CREATE TRIGGER test_fail_survey_delete BEFORE DELETE ON surveys
    BEGIN SELECT RAISE(ABORT, 'TEST_ROLLBACK'); END;`);
  assert.equal((await api(path, body, 'DELETE')).status, 500);
  assert.deepEqual((await ok<{ answers: object }>(await load(first))).answers, { rating: 4 });
  db.sqlite.exec('DROP TRIGGER test_fail_survey_delete');

  assert.deepEqual(await ok(await api(path, body, 'DELETE')), { deleted: true });
  assert.equal((await api(path, body, 'DELETE')).status, 404);
  assert.deepEqual(
    (await list()).map((item) => item.id),
    [other.id]
  );
  for (const link of [first, second]) {
    assert.deepEqual(await ok(await load(link)), { state: 'unavailable' });
    assert.equal((await submit(link, { rating: 3 })).status, 404);
  }
  for (const record of records) {
    assert.equal((await api('survey-responses/' + record.id)).status, 404);
    assert.equal(
      db.sqlite
        .prepare('SELECT count(*) n FROM survey_response_revisions WHERE response_id=?')
        .get(record.id)?.n,
      0
    );
  }
  const stats = await ok<SurveyStats>(
    await api('survey-responses?analytics=1&survey=' + survey.code)
  );
  assert.deepEqual([stats.issued, stats.opened, stats.submitted], [0, 0, 0]);
  assert.deepEqual((await ok<{ answers: object }>(await load(keep))).answers, { rating: 5 });
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM appointments').get()?.n, 3);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  const audit = db.sqlite
    .prepare("SELECT after_json FROM audit_events WHERE action='survey.deleted'")
    .all();
  assert.equal(audit.length, 1);
  assert.deepEqual(JSON.parse(String(audit[0].after_json)), { code: survey.code });
  const draft = await ok<SurveyTemplate>(await api('surveys', { name: '可删除的草稿' }));
  await ok(
    await api(
      'surveys/' + draft.code,
      { id: draft.id, revision: draft.revision, confirmed: true },
      'DELETE'
    )
  );
  assert.deepEqual(
    (await list()).map((item) => item.id),
    [other.id]
  );
});

test('a name-only draft exposes one set of survey settings and updates deadlines through its code', async (t) => {
  const { api, db, ok, list, saveSurvey, issue, exportCsv, load } = await fixture(t);
  const item = await ok<SurveyTemplate>(await api('surveys', { name: '  待配置问卷  ' }));
  assert.equal(item.name, '待配置问卷');
  assert.equal(item.definition.questions.length, 0);
  assert.equal(
    (
      await api(
        'surveys/' + item.code,
        { name: item.name, revision: item.revision, definition: item.definition },
        'PATCH'
      )
    ).status,
    400
  );
  assert.equal((await api('survey-campaigns', { name: '独立批次' })).status, 404);
  assert.equal((await api('survey-campaigns')).status, 404);
  const path = 'surveys/' + item.code;
  const readSettings = async () =>
    present((await list()).find((row) => row.code === item.code)?.collection);
  const draft = await readSettings();
  assert.deepEqual([draft.status, draft.configured, draft.expires_at], ['draft', false, null]);
  assert.equal(
    (
      await api(
        path + '/status',
        { status: 'active', revision: draft.revision, confirmed: true },
        'PATCH'
      )
    ).status,
    409
  );
  const links = { survey: item.code, appointmentIds: ['repair-2'], confirmed: true };
  assert.equal((await api('survey-assignments', links)).status, 409);
  assert.equal((await api('survey-assignments/preview', links)).status, 409);
  assert.equal((await api('survey-appointments?survey=' + item.code)).status, 409);

  const config = { campuses: ['浑南'], revision: draft.revision, permanent: true };
  assert.equal((await api(path + '/settings', config, 'PATCH')).status, 409);
  await ok<SurveyTemplate>(
    await api(
      'surveys/' + item.code,
      {
        name: item.name,
        revision: item.revision,
        definition
      },
      'PATCH'
    )
  );
  const otherSurvey = await saveSurvey();
  assert.equal((await api(path + '/settings', config, 'PATCH', '20261002')).status, 403);
  assert.equal(
    (await api(path + '/settings', { ...config, campuses: ['南湖'] }, 'PATCH', '20261003')).status,
    403
  );
  assert.equal(
    (
      await api(
        path + '/settings',
        { ...config, permanent: false, expiresAt: '2026-11-06T10:00:00.000Z' },
        'PATCH'
      )
    ).status,
    400
  );
  assert.deepEqual(await readSettings(), draft);

  const saved = await ok<SurveyCollectionSettings>(await api(path + '/settings', config, 'PATCH'));
  assert.deepEqual(
    [saved.status, saved.configured, saved.expires_at],
    ['draft', true, surveyPermanentExpiry]
  );
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM survey_campaigns').get()?.n, 1);
  assert.equal((await api(path + '/settings', config, 'PATCH')).status, 409);
  const edited = await ok<SurveyCollectionSettings>(
    await api(
      path + '/settings',
      {
        ...config,
        revision: saved.revision,
        permanent: false,
        expiresAt: '2100-06-10T12:00:00.000Z'
      },
      'PATCH'
    )
  );
  assert.equal(edited.expires_at, '2100-06-10T12:00:00.000Z');
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM survey_campaigns').get()?.n, 1);
  assert.throws(
    () =>
      db.sqlite
        .prepare('UPDATE survey_campaigns SET version_id=? WHERE id=?')
        .run(
          db.sqlite.prepare('SELECT current_version_id FROM surveys WHERE id=?').get(otherSurvey.id)
            ?.current_version_id ?? null,
          item.id
        ),
    /SURVEY_CAMPAIGN_OWNER/
  );
  const [record] = (await issue(item.code, ['repair-2'])).created;
  const link = (await exportCsv({ ids: [record.id] })).links[0];
  const active = present((await list()).find((row) => row.id === item.id)?.collection);
  assert.equal(active.status, 'active');
  assert.equal(
    (
      await api(
        path + '/settings',
        { ...config, campuses: ['南湖', '浑南'], revision: active.revision },
        'PATCH'
      )
    ).status,
    409
  );
  const lifetime = await ok<SurveyCollectionSettings>(
    await api(path + '/settings', { ...config, revision: active.revision }, 'PATCH')
  );
  assert.equal(lifetime.expires_at, surveyPermanentExpiry);
  const records = await ok<{ items: SurveyAssignment[] }>(await api('survey-assignments'));
  assert.equal(
    records.items.find((row) => row.id === record.id)?.expires_at,
    surveyPermanentExpiry
  );
  assert.equal((await ok<{ state: string }>(await load(link))).state, 'fillable');
  t.mock.timers.setTime(Date.parse(surveyPermanentExpiry));
  assert.deepEqual(await ok(await load(link)), { state: 'expired' });
});

test('links survive repeated open/pause cycles, while rotation and once-only submission still apply', async (t) => {
  const {
    db,
    api,
    ok,
    list,
    saveSurvey,
    configure,
    open,
    transition,
    issue,
    exportCsv,
    load,
    submit
  } = await fixture(t);
  const survey = await saveSurvey({ ...definition, policy: 'submit_once' });
  const collection = await configure(survey);
  assert.deepEqual(
    (await ok<{ items: unknown[] }>(await api('survey-appointments?status=cancelled'))).items
      .length,
    1
  );
  const preview = await ok<{ count: number }>(
    await api('survey-assignments/preview', {
      survey: survey.code,
      appointmentIds: ['repair-2', 'repair-3']
    })
  );
  assert.equal(preview.count, 2);
  assert.equal((await list())[0].collection?.status, 'draft');
  const first = await issue(survey.code, ['repair-2', 'repair-3', 'repair-3']);
  assert.equal(first.created.length, 2);
  const duplicate = await issue(survey.code, ['repair-2'], {
    strategy: 'new'
  });
  assert.equal(duplicate.skipped, 1);
  assert.equal(duplicate.created.length, 0);
  assert.equal(
    (
      await api(
        'survey-assignments',
        { confirmed: true, survey: survey.code, appointmentIds: ['repair-2'] },
        'POST',
        '20261003'
      )
    ).status,
    400
  );
  const getLink = async (id: string) => (await exportCsv({ ids: [id] })).links[0];
  const north = first.created.find((row) => row.appointment_id === 'repair-3')!;
  const south = first.created.find((row) => row.appointment_id === 'repair-2')!;
  const draft = await getLink(north.id);
  let current = present((await list())[0].collection);
  assert.equal(current.status, 'active');
  const openedAt = current.opened_at;
  assert.equal((await ok<{ state: string }>(await load(draft))).state, 'fillable');
  current = await transition(survey.code, current, 'paused');
  assert.deepEqual(await ok(await load(draft)), { state: 'paused' });
  assert.equal((await submit(draft, { rating: 4 })).status, 404);
  assert.equal((await issue(survey.code, ['repair-3'])).skipped, 1);
  current = present((await list())[0].collection);
  assert.equal(current.status, 'active');
  const racing = await Promise.all([submit(draft, { rating: 4 }), submit(draft, { rating: 3 })]);
  assert.deepEqual(racing.map((response) => response.status).sort(), [200, 409]);
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM survey_response_revisions').get()?.n, 1);
  const locked = await ok(await load(draft));
  assert.deepEqual(locked, { state: 'locked', completionMessage: '谢谢' });
  const before = await getLink(south.id);
  const regenerated = await ok<SurveyAssignment>(
    await api('survey-assignments/' + south.id + '/regenerate', { confirmed: true, revision: 0 })
  );
  const after = await getLink(south.id);
  assert.equal(regenerated.id, south.id);
  assert.ok(!JSON.stringify(regenerated).includes(after.assignment));
  assert.notEqual(after.assignment, before.assignment);
  assert.deepEqual(await ok(await load(before)), { state: 'unavailable' });
  assert.equal((await submit(before, { rating: 5 })).status, 404);
  assert.equal((await ok<{ state: string }>(await load(after))).state, 'fillable');
  const statusRequest = (status: string, revision = current.revision) =>
    api('surveys/' + survey.code + '/status', { status, revision, confirmed: true }, 'PATCH');
  for (const status of ['closed', 'archived'])
    assert.equal((await statusRequest(status)).status, 409);
  t.mock.timers.setTime(start.getTime() + 30000);
  for (let cycle = 0; cycle < 2; cycle++) {
    const previousRevision = current.revision;
    current = await transition(survey.code, current, 'paused');
    assert.equal((await statusRequest('active', previousRevision)).status, 409);
    assert.deepEqual(await ok(await load(after)), { state: 'paused' });
    assert.equal((await submit(after, { rating: 4 })).status, 404);
    current = await open(survey.code, current);
    assert.deepEqual([current.opened_at, current.expires_at], [openedAt, collection.expires_at]);
    assert.deepEqual(await getLink(south.id), after);
    assert.equal((await ok<{ state: string }>(await load(after))).state, 'fillable');
    assert.deepEqual(await ok(await load(draft)), locked);
  }
  assert.equal(
    db.sqlite
      .prepare('SELECT count(*) n FROM survey_assignments WHERE revoked_at IS NOT NULL')
      .get()?.n,
    0
  );
  const other = await saveSurvey(definition, '第二份问卷');
  await open(other.code, await configure(other, '2026-11-07T10:00:00.000Z'));
  const id = (await issue(other.code, ['repair-2'])).created[0].id;
  assert.equal((await issue(other.code, ['repair-2'])).reused[0].id, id);
  const soon = await getLink(id);
  t.mock.timers.setTime(Date.parse('2026-11-07T10:00:00.000Z'));
  assert.deepEqual(await ok(await load(soon)), { state: 'expired' });
  db.sqlite.prepare('UPDATE survey_assignments SET expires_at=? WHERE id=?').run('invalid', id);
  assert.deepEqual(await ok(await load(soon)), { state: 'unavailable' });
  const unusual = await ok<{ items: SurveyAssignment[] }>(
    await api('survey-assignments?status=error')
  );
  assert.deepEqual(
    unusual.items.map((row) => row.id),
    [id]
  );
  for (const event of ['paused', 'resumed']) {
    assert.equal(
      db.sqlite
        .prepare('SELECT count(*) n FROM audit_events WHERE action=?')
        .get('survey.campaign.' + event)?.n,
      3
    );
  }
  assert.ok(!db.sqlite.prepare('PRAGMA foreign_key_check').all().length);
});

test('generation accepts more than 50 orders and opens only after the entire operation succeeds', async (t) => {
  const { db, api, ok, list, saveSurvey, configure, issue, exportCsv, load } = await fixture(t);
  const survey = await saveSurvey();
  await configure(survey);
  const orders = Array.from({ length: 1001 }, (_, i) => 'batch-' + String(i).padStart(4, '0'));
  for (const id of orders) seedAppointment(db, { id, status: 'cancelled' });
  const input = { survey: survey.code, appointmentIds: orders };
  assert.equal(
    (await ok<{ count: number }>(await api('survey-assignments/preview', input))).count,
    orders.length
  );
  assert.equal(
    (await api('survey-assignments', { ...input, confirmed: true }, 'POST', '20261003')).status,
    403
  );
  db.sqlite.exec(`CREATE TRIGGER reject_last_survey_assignment BEFORE INSERT ON survey_assignments
    WHEN NEW.appointment_id='batch-1000' BEGIN SELECT RAISE(ABORT, 'test issuance failure'); END;`);
  assert.equal((await api('survey-assignments', { ...input, confirmed: true })).status, 500);
  assert.equal((await list())[0].collection?.status, 'draft');
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM survey_assignments').get()?.n, 0);
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM survey_reserved_short_codes').get()?.n, 0);
  db.sqlite.exec('DROP TRIGGER reject_last_survey_assignment');
  const created = (await issue(survey.code, orders)).created;
  assert.equal(created.length, orders.length);
  assert.equal((await list())[0].collection?.status, 'active');
  const link = (await exportCsv({ ids: [created[0].id] })).links[0];
  assert.equal((await ok<{ state: string }>(await load(link))).state, 'fillable');
  assert.equal(
    db.sqlite
      .prepare("SELECT count(*) n FROM audit_events WHERE action='survey.campaign.activated'")
      .get()?.n,
    1
  );
});

test('one questionnaire manages legacy links and answers without reopening paused links', async (t) => {
  const migration = '0066_survey_campaign_drafts.sql';
  const { api, ok, db, list, load, submit, transition, exportCsv } = await fixture(t, migration);
  const survey = '123456';
  const surveyId = crypto.randomUUID();
  const primary = crypto.randomUUID();
  const history = crypto.randomUUID();
  const standaloneId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const created = start.toISOString();
  const expires = '2026-12-06T10:00:00.000Z';
  const member = 'member-20261001';
  db.sqlite
    .prepare(
      "INSERT INTO surveys (id,code,name,status,created_at,updated_at) VALUES (?,?,?,'active',?,?)"
    )
    .run(surveyId, survey, '已有问卷', created, created);
  db.sqlite
    .prepare('INSERT INTO survey_versions VALUES (?,?,1,?,?,?,?,?,?,?)')
    .run(
      versionId,
      surveyId,
      definition.title,
      definition.description,
      definition.completionMessage,
      JSON.stringify(definition),
      definition.policy,
      created,
      member
    );
  db.sqlite.prepare('UPDATE surveys SET current_version_id=? WHERE id=?').run(versionId, surveyId);
  const insertBatch = db.sqlite.prepare(
    'INSERT INTO survey_campaigns(id,name,version_id,campuses_json,status,expires_at,created_at,created_by) VALUES(?,?,?,?,?,?,?,?)'
  );
  insertBatch.run(
    primary,
    '开放中的批次',
    versionId,
    '["南湖"]',
    'active',
    expires,
    created,
    member
  );
  insertBatch.run(
    history,
    '既有批次',
    versionId,
    '["南湖","浑南"]',
    'paused',
    expires,
    created,
    member
  );
  const insertAssignment = db.sqlite.prepare(
    'INSERT INTO survey_assignments(id,campaign_id,appointment_id,survey_id,version_id,assignment_code,created_at,created_by,expires_at) VALUES (?,?,?,?,?,?,?,?,?)'
  );
  const historyId = crypto.randomUUID();
  const historyLink = { survey, assignment: '12'.repeat(16) };
  const standaloneLink = { survey, assignment: '34'.repeat(16) };
  insertAssignment.run(
    historyId,
    history,
    'repair-3',
    surveyId,
    versionId,
    historyLink.assignment,
    created,
    member,
    expires
  );
  insertAssignment.run(
    standaloneId,
    null,
    'repair-2',
    surveyId,
    versionId,
    standaloneLink.assignment,
    created,
    member,
    expires
  );
  db.sqlite
    .prepare('INSERT INTO survey_response_revisions VALUES (?,1,?,?,?,?,?)')
    .run(standaloneId, 'old-request', 'old-hash', '{"rating":4}', '{"rating":4}', created);
  db.sqlite.exec(readFileSync('migrations/' + migration, 'utf8'));
  db.sqlite.exec(readFileSync('migrations/0067_live_survey_settings.sql', 'utf8'));
  db.sqlite.exec(readFileSync('migrations/0068_unified_survey_collection.sql', 'utf8'));
  db.sqlite.exec(readFileSync('migrations/0069_survey_short_codes.sql', 'utf8'));

  const surveys = await list();
  assert.deepEqual(
    surveys.map((row) => row.code),
    [survey]
  );
  const settings = present(surveys[0].collection);
  assert.deepEqual([settings.status, settings.expires_at], ['active', expires]);
  const scoped = await ok<{ items: SurveyTemplate[] }>(
    await api('surveys', undefined, 'GET', '20261003')
  );
  assert.equal(scoped.items[0].collection?.canManage, false);
  assert.equal(
    (
      await api(
        'surveys/' + survey + '/status',
        {
          confirmed: true,
          status: 'paused',
          revision: settings.revision
        },
        'PATCH',
        '20261003'
      )
    ).status,
    403
  );
  assert.equal(
    (
      await api(
        'survey-assignments/revoke',
        {
          confirmed: true,
          survey
        },
        'POST',
        '20261003'
      )
    ).status,
    403
  );
  assert.ok(!JSON.stringify(surveys).includes(history));
  assert.equal((await api('survey-campaigns/' + history)).status, 404);
  const records = async () =>
    (await ok<{ items: SurveyAssignment[] }>(await api('survey-assignments?survey=' + survey)))
      .items;
  assert.deepEqual(
    new Set((await records()).map((row) => row.id)),
    new Set([historyId, standaloneId])
  );
  const stats = await ok<SurveyStats>(await api('survey-responses?analytics=1&survey=' + survey));
  assert.deepEqual([stats.issued, stats.submitted], [2, 1]);
  assert.deepEqual(await ok(await load(historyLink)), { state: 'paused' });
  assert.deepEqual((await ok<{ answers: object }>(await load(standaloneLink))).answers, {
    rating: 4
  });
  await ok(await submit(standaloneLink, { rating: 5 }));
  const updated = await ok<SurveyCollectionSettings>(
    await api(
      'surveys/' + survey + '/settings',
      {
        revision: settings.revision,
        campuses: settings.campuses,
        permanent: true
      },
      'PATCH'
    )
  );
  assert.ok((await records()).every((row) => row.expires_at === surveyPermanentExpiry));
  assert.deepEqual(await ok(await load(historyLink)), { state: 'paused' });
  const paused = await transition(survey, updated, 'paused');
  assert.deepEqual(await ok(await load(standaloneLink)), { state: 'paused' });
  const active = await transition(survey, paused, 'active');
  assert.deepEqual(await ok(await load(historyLink)), { state: 'paused' });
  const original = (await exportCsv({ ids: [standaloneId] })).links[0];
  assert.deepEqual(original, standaloneLink);
  const record = present((await records()).find((row) => row.id === standaloneId));
  await ok(
    await api('survey-assignments/' + standaloneId + '/regenerate', {
      confirmed: true,
      revision: record.revision
    })
  );
  const regenerated = (await exportCsv({ ids: [standaloneId] })).links[0];
  assert.match(regenerated.assignment, /^[0-9a-z]{6}$/);
  assert.deepEqual(await ok(await load(standaloneLink)), { state: 'unavailable' });
  assert.deepEqual((await ok<{ answers: object }>(await load(regenerated))).answers, { rating: 5 });
  // Simulate older installations that already have a stopped questionnaire.
  db.sqlite.prepare("UPDATE survey_campaigns SET status='closed' WHERE id=?").run(primary);
  assert.deepEqual(await ok(await load(historyLink)), { state: 'closed' });
  assert.deepEqual(await ok(await load(regenerated)), { state: 'closed' });
  for (const status of ['active', 'archived'])
    assert.equal(
      (
        await api(
          'surveys/' + survey + '/status',
          { status, revision: active.revision, confirmed: true },
          'PATCH'
        )
      ).status,
      409
    );
  assert.deepEqual(
    (await ok<{ answers: object }>(await api('survey-responses/' + standaloneId))).answers,
    { rating: 5 }
  );
  assert.throws(
    () =>
      insertBatch.run(
        crypto.randomUUID(),
        '不能新增第二批次',
        versionId,
        '["南湖"]',
        'draft',
        expires,
        created,
        member
      ),
    /SURVEY_CAMPAIGN_OWNER/
  );
  db.sqlite.prepare("UPDATE survey_campaigns SET status='archived' WHERE id=?").run(primary);
  assert.equal(
    (
      await api(
        'surveys/' + survey + '/restore',
        { revision: surveys[0].revision, confirmed: true },
        'PATCH'
      )
    ).status,
    404
  );
  assert.deepEqual(await ok(await load(regenerated)), { state: 'closed' });
  await ok(
    await api(
      'surveys/' + survey,
      { id: surveyId, revision: surveys[0].revision, confirmed: true },
      'DELETE'
    )
  );
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM survey_campaigns').get()?.n, 0);
  assert.equal(db.sqlite.prepare('SELECT count(*) n FROM survey_assignments').get()?.n, 0);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('validation covers all controlled question types and unbiased code generation', () => {
  const questions = [
    ...definition.questions,
    ...(['single', 'multiple', 'short'] as const).map((type) => ({
      id: type,
      type,
      title: type,
      help: '',
      required: true,
      options: [
        { id: 'x', label: '甲' },
        { id: 'y', label: '乙' }
      ]
    }))
  ];
  const form = surveyDefinition({ ...definition, questions }, true);
  assert.throws(
    () =>
      surveyDefinition(
        { ...definition, questions: [{ ...form.questions[0], id: '__proto__' }] },
        true
      ),
    /编号无效/
  );
  assert.throws(
    () =>
      surveyDefinition({ ...definition, questions: [...form.questions, form.questions[0]] }, true),
    /编号重复/
  );
  assert.deepEqual(
    Object.keys(
      validateSurveyAnswers(form.questions, {
        rating: '5',
        single: 'z',
        multiple: ['x', 'x'],
        short: 'x'.repeat(201),
        comment: 'x'.repeat(2001)
      }).fields
    ).sort(),
    ['comment', 'multiple', 'rating', 'short', 'single']
  );
  assert.deepEqual(
    validateSurveyAnswers(form.questions, {
      rating: 5,
      single: 'x',
      multiple: ['y', 'x'],
      short: ' 文本 '
    }).answers,
    { rating: 5, single: 'x', multiple: ['x', 'y'], short: '文本' }
  );
  assert.equal(
    surveyCode((bytes) => {
      bytes.set([255, 254, 0, 1, 2, 3, 4, 5]);
      return bytes;
    }),
    '012345'
  );
  assert.equal(
    randomSurveyId((bytes) => {
      bytes.set([255, 252, 0, 9, 10, 35, 36, 251]);
      return bytes;
    }),
    '09az0z'
  );
});

test('database uniqueness retries both identifiers without duplicating audit events', async (t) => {
  const { db, api, ok, issue, saveSurvey, configure, exportCsv } = await fixture(t);
  const random = crypto.getRandomValues.bind(crypto);
  const codes = [4, 4, 5],
    ids = [6, 6, 7, 6, 8, 8, 7, 9];
  t.mock.method(crypto, 'getRandomValues', (bytes: Uint8Array<ArrayBuffer>) => {
    const values = bytes.length === 8 ? codes : bytes.length === 12 ? ids : [];
    return values.length ? bytes.fill(values.shift()!) : random(bytes);
  });
  const a = await saveSurvey(),
    b = await saveSurvey(definition, '第二份问卷');
  assert.deepEqual([a.code, b.code], ['444444', '555555']);
  await configure(a);
  await configure(b);
  const { id } = (await issue(a.code, ['repair-2'])).created[0];
  await issue(b.code, ['repair-3']);
  const rotate = async (revision: number) =>
    ok<SurveyAssignment>(
      await api('survey-assignments/' + id + '/regenerate', { confirmed: true, revision })
    );
  await rotate(0);
  await rotate(1);
  assert.equal((await exportCsv({ ids: [id] })).links[0].assignment, '999999');
  assert.deepEqual(
    db.sqlite
      .prepare('SELECT code FROM survey_reserved_short_codes ORDER BY code')
      .all()
      .map((row) => row.code),
    ['666666', '777777', '888888', '999999']
  );
  assert.equal(
    db.sqlite
      .prepare("SELECT count(*) n FROM audit_events WHERE action='survey.assignment.created'")
      .get()?.n,
    2
  );
  assert.equal(
    db.sqlite.prepare("SELECT count(*) n FROM audit_events WHERE action='survey.created'").get()?.n,
    2
  );
});
