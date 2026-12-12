import type { surveyRepository } from '../../db/surveys.ts';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');

export const validSurveyLink = (survey: string, id: string) =>
  /^[0-9]{6}$/.test(survey) && /^(?:[0-9a-z]{6}|[a-f0-9]{32})$/.test(id);

// Derive a stable, separate preview ID from the questionnaire's existing random UUID.
export async function surveyPreviewId(surveyId: string) {
  const bytes = new TextEncoder().encode('survey-preview:' + surveyId);
  return 'p-' + hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 16));
}

export async function findSurveyPreview(
  repo: Pick<ReturnType<typeof surveyRepository>, 'previewContent'>,
  code: string,
  preview: string
) {
  if (!/^[0-9]{6}$/.test(code) || !/^p-[a-f0-9]{32}$/.test(preview)) return null;
  const row = await repo.previewContent(code);
  return row && (await surveyPreviewId(row.id)) === preview ? row : null;
}

export function surveyCode(
  fill = (bytes: Uint8Array<ArrayBuffer>) => crypto.getRandomValues(bytes)
) {
  let code = '';
  while (code.length < 6)
    for (const n of fill(new Uint8Array(8))) {
      if (n < 250) code += n % 10;
      if (code.length === 6) break;
    }
  return code;
}

const surveyIdAlphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
export function randomSurveyId(
  fill = (bytes: Uint8Array<ArrayBuffer>) => crypto.getRandomValues(bytes)
) {
  let code = '';
  while (code.length < 6)
    for (const n of fill(new Uint8Array(12))) {
      if (n < 252) code += surveyIdAlphabet[n % 36];
      if (code.length === 6) break;
    }
  return code;
}

export async function surveyAnswerDigest(answers: object) {
  const bytes = new TextEncoder().encode(JSON.stringify(answers));
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}
