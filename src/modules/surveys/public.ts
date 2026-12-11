const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');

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
