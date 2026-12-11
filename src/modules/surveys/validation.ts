import type { SurveyDefinition, SurveyQuestionType } from '../../../shared/surveys.ts';
import { surveyQuestionTypes } from '../../../shared/surveys.ts';
import { isObject } from '../../../shared/api-types.ts';
import { fail } from '../../lib/http.ts';

export function surveyText(value: unknown, label: string, max: number, required = true) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (
    (value !== undefined && typeof value !== 'string') ||
    (required && !text) ||
    text.length > max
  )
    fail(400, `请填写有效的「${label}」（最多 ${max} 字）`);
  return text;
}

const stableId = (value: unknown) => {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value) ||
    Object.hasOwn(Object.prototype, value) ||
    value === 'answers'
  )
    fail(400, '题目或选项编号无效');
  return value;
};
export function surveyDefinition(value: unknown, publish = false): SurveyDefinition {
  if (
    !isObject(value) ||
    !Array.isArray(value.questions) ||
    value.questions.length > 30 ||
    (publish && !value.questions.length)
  )
    fail(400, '问卷须配置 1–30 道题目后才能发布');
  const policy = value.policy;
  if (policy !== 'submit_once' && policy !== 'replace_latest') fail(400, '提交规则无效');
  const ids = new Set<string>();
  const questions = value.questions.map((q: unknown) => {
    if (
      !isObject(q) ||
      !surveyQuestionTypes.includes(q.type as SurveyQuestionType) ||
      typeof q.required !== 'boolean'
    )
      fail(400, '题型或必填设置无效');
    const id = stableId(q.id);
    if (ids.has(id)) fail(400, '题目编号重复');
    ids.add(id);
    const type = q.type as SurveyQuestionType;
    const choices = type === 'single' || type === 'multiple';
    const rawOptions = choices ? q.options : [];
    if (
      !Array.isArray(rawOptions) ||
      rawOptions.length > 15 ||
      (publish && choices && rawOptions.length < 2)
    )
      fail(400, '选择题发布时须有 2–15 个选项');
    const options = rawOptions.map((option: unknown) => {
      if (!isObject(option)) fail(400, '选项格式错误');
      return { id: stableId(option.id), label: surveyText(option.label, '选项', 120, publish) };
    });
    if (
      new Set(options.map((option) => option.id)).size !== options.length ||
      (publish && new Set(options.map((option) => option.label)).size !== options.length)
    )
      fail(400, '选项编号或内容重复');
    return {
      id,
      type,
      options,
      title: surveyText(q.title, '题目标题', 200, publish),
      help: surveyText(q.help, '题目帮助', 500, false),
      required: q.required
    };
  });
  return {
    policy,
    questions,
    title: surveyText(value.title, '对外标题', 120, publish),
    description: surveyText(value.description, '对外说明', 3000, false),
    completionMessage:
      surveyText(value.completionMessage, '完成提示', 500, false) || '感谢参与回访。'
  };
}

export function surveyIds(value: unknown, max?: number) {
  if (
    !Array.isArray(value) ||
    !value.length ||
    (max !== undefined && value.length > max) ||
    value.some((id) => typeof id !== 'string' || !id.trim() || id.length > 128)
  )
    fail(400, max === undefined ? '请至少选择一条有效记录' : `请选择 1–${max} 条有效记录`);
  return [...new Set<string>(value)];
}

export function surveyExpiry(value: unknown, now: string) {
  const start = Date.parse(now);
  const expires =
    typeof value === 'string' &&
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:[.][0-9]{3})?Z$/.test(value)
      ? Date.parse(value)
      : NaN;
  if (!Number.isFinite(expires) || expires <= start) fail(400, '请输入未来的有效期');
  const iso = new Date(expires).toISOString();
  if (value !== iso && value !== iso.replace('.000Z', 'Z')) fail(400, '有效期日期无效');
  return iso;
}
