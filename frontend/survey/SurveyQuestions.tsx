import type { SurveyAnswers, SurveyQuestion } from '../../shared/surveys.ts';
import { surveyTextLimits } from '../../shared/surveys.ts';
import { useId } from 'react';

export function SurveyQuestions({
  questions,
  answers,
  errors = {},
  change
}: {
  questions: readonly SurveyQuestion[];
  answers: SurveyAnswers;
  errors?: Record<string, string>;
  change: (id: string, value: SurveyAnswers[string]) => void;
}) {
  const prefix = useId();
  return questions.map((question, index) => {
    const id = prefix + question.id,
      value = answers[question.id];
    const help = question.help ? id + '-help' : undefined;
    const error = errors[question.id] ? id + '-error' : undefined;
    const description = [help, error].filter(Boolean).join(' ') || undefined;
    const text = question.type === 'short' || question.type === 'long';
    const options =
      question.type === 'rating'
        ? [1, 2, 3, 4, 5].map((score) => ({ id: score, label: score + ' 分' }))
        : question.options;
    return (
      <fieldset key={question.id} className="survey-question" aria-describedby={description}>
        <legend>
          {index + 1}. {question.title}
          {question.required ? '（必填）' : ''}
        </legend>
        {question.help && <p id={help}>{question.help}</p>}
        {text ? (
          <>
            <label className="survey-sr-only" htmlFor={id}>
              {question.title}
            </label>
            {question.type === 'long' ? (
              <textarea
                data-track="survey.question.long"
                id={id}
                rows={5}
                value={typeof value === 'string' ? value : ''}
                maxLength={surveyTextLimits.long}
                onChange={(event) => change(question.id, event.target.value)}
                aria-required={question.required}
                aria-invalid={!!error}
                aria-describedby={description}
              />
            ) : (
              <input
                data-track="survey.question.short"
                id={id}
                value={typeof value === 'string' ? value : ''}
                maxLength={surveyTextLimits.short}
                onChange={(event) => change(question.id, event.target.value)}
                aria-required={question.required}
                aria-invalid={!!error}
                aria-describedby={description}
              />
            )}
          </>
        ) : (
          <div
            className={
              question.type === 'rating' ? 'survey-options survey-rating' : 'survey-options'
            }
          >
            {options.map((option) => {
              const multiple = question.type === 'multiple' && typeof option.id === 'string';
              const picked = Array.isArray(value) ? value : [];
              return (
                <label key={option.id} className="survey-option">
                  <input
                    data-track="survey.question.choice"
                    type={multiple ? 'checkbox' : 'radio'}
                    name={id}
                    checked={multiple ? picked.includes(String(option.id)) : value === option.id}
                    onChange={(event) =>
                      change(
                        question.id,
                        multiple
                          ? event.target.checked
                            ? [...picked, String(option.id)]
                            : picked.filter((item) => item !== option.id)
                          : option.id
                      )
                    }
                  />
                  {option.label}
                </label>
              );
            })}
          </div>
        )}
        {error && (
          <p id={error} className="survey-error">
            {errors[question.id]}
          </p>
        )}
      </fieldset>
    );
  });
}
