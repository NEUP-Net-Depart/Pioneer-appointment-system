export const surveyQuestionTypes = ['rating', 'single', 'multiple', 'short', 'long'] as const;
export type SurveyQuestionType = (typeof surveyQuestionTypes)[number];
export const surveyQuestionLabels: Record<SurveyQuestionType, string> = {
  rating: '评分（1–5 分）',
  single: '单选',
  multiple: '多选',
  short: '短文本',
  long: '长文本'
};
export type SurveyPolicy = 'submit_once' | 'replace_latest';
export interface SurveyQuestion {
  id: string;
  title: string;
  type: SurveyQuestionType;
  required: boolean;
  help: string;
  options: { id: string; label: string }[];
}
export interface SurveyDefinition {
  title: string;
  description: string;
  completionMessage: string;
  policy: SurveyPolicy;
  questions: SurveyQuestion[];
}
export type SurveyAnswers = Record<string, string | number | string[]>;
export const surveyTextLimits = { short: 200, long: 2000 };
// 2099-01-01 00:00 in Asia/Shanghai.
export const surveyPermanentExpiry = '2098-12-31T16:00:00.000Z';
export const surveyAssignmentStatuses = [
  'ready',
  'opened',
  'submitted',
  'revoked',
  'draft',
  'error'
] as const;
export type SurveyAssignmentStatus = (typeof surveyAssignmentStatuses)[number];
export type SurveyWritableCollectionStatus = 'active' | 'paused';
// Previously closed or archived questionnaires remain terminal for existing data.
export type SurveyCollectionStatus =
  | 'draft'
  | SurveyWritableCollectionStatus
  | 'closed'
  | 'archived';
export const surveyNextCollectionStatus: Record<
  SurveyCollectionStatus,
  SurveyWritableCollectionStatus | null
> = {
  draft: 'active',
  active: 'paused',
  paused: 'active',
  closed: null,
  archived: null
};
export const surveyLinkMessage = '此调查链接目前无法填写。请核对原链接，或联系发送方。';
export const surveyPrivacy =
  '回答仅用于维修服务回访与改进。有权限的工作人员可将回答关联到工单，本问卷并非匿名。链接过期后，已提交的回答不会自动删除；如需了解保存期限或申请删除，请联系发送方。请勿填写密码、证件号码或其他无关敏感信息。';
export type PublicSurvey =
  | { state: 'unavailable' | 'paused' | 'expired' | 'closed' | 'revoked' }
  | { state: 'locked'; completionMessage: string }
  | {
      state: 'fillable';
      contentId: string;
      definition: SurveyDefinition;
      answers: SurveyAnswers;
      submitted: boolean;
    };

export function validateSurveyAnswers(questions: readonly SurveyQuestion[], input: unknown) {
  const answers: SurveyAnswers = {};
  const scores: Record<string, number> = {};
  const fields: Record<string, string> = {};
  const source =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;
  if (!source || Object.keys(source).some((id) => !questions.some((q) => q.id === id)))
    fields.answers = '答案与问卷题目不匹配。';
  for (const q of questions) {
    const raw = source && Object.hasOwn(source, q.id) ? source[q.id] : undefined;
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && !value.length)
    ) {
      if (q.required) fields[q.id] = '请回答此题。';
    } else if (q.type === 'rating') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5)
        fields[q.id] = '请选择 1–5 分。';
      else {
        answers[q.id] = value;
        scores[q.id] = value;
      }
    } else if (q.type === 'single') {
      if (typeof value !== 'string' || !q.options.some((option) => option.id === value))
        fields[q.id] = '请选择一个有效选项。';
      else answers[q.id] = value;
    } else if (q.type === 'multiple') {
      if (
        !Array.isArray(value) ||
        value.length > q.options.length ||
        new Set(value).size !== value.length ||
        value.some((id) => !q.options.some((option) => option.id === id))
      )
        fields[q.id] = '请选择有效且不重复的选项。';
      else
        answers[q.id] = q.options
          .filter((option) => value.includes(option.id))
          .map((option) => option.id);
    } else {
      if (typeof value !== 'string' || value.length > surveyTextLimits[q.type])
        fields[q.id] = '文本格式不正确或超出字数限制。';
      else answers[q.id] = value;
    }
  }
  return { answers, scores, fields };
}
