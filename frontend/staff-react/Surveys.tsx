import type { StaffProfileDto } from '../../shared/staff-types.ts';
import type { SurveyTemplate } from './survey-types.ts';
import type { AskSurvey, SurveyAction } from './survey-ui.tsx';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { staffPermission } from '../../shared/staff-access.ts';
import { CAMPUSES } from '../../shared/constants.ts';
import { Modal, Notice } from './field/ui.tsx';
import { SurveyAssignments } from './SurveyAssignments.tsx';
import { SurveyResponses } from './SurveyResponses.tsx';
import { SurveySettings } from './SurveySettings.tsx';
import { surveyQueryKey, SurveyQueryState, useSurveyQuery } from './survey-ui.tsx';
import { WorkspaceHeader } from './WorkspaceHeader.tsx';
import {
  surveyWorkspaceEntries,
  surveyWorkspaceGroup,
  type SurveyWorkspaceSection
} from './workspace-navigation.ts';
import './surveys.css';

interface Confirmation {
  title: string;
  description: string;
  operation: () => Promise<unknown>;
  success?: string;
  refresh?: boolean;
}

export function Surveys({
  user,
  section,
  survey,
  onNavigate
}: {
  user: StaffProfileDto;
  section: SurveyWorkspaceSection;
  survey: string;
  onNavigate: (section: SurveyWorkspaceSection, code: string) => void;
}) {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const running = useRef(false);
  const client = useQueryClient();
  const templates = useSurveyQuery<{
    items: SurveyTemplate[];
    manageCampuses: string[];
    responseCampuses: string[];
  }>('/api/surveys');
  const items = templates.data?.items ?? [];
  const campuses = templates.data?.manageCampuses ?? [];
  const canExport = staffPermission(user, 'survey.export');
  const canReadAnswers = staffPermission(user, 'survey.response.read');
  const notify = (text: string) => {
    setError('');
    setMessage(text);
  };
  const run: SurveyAction = async (operation, success, refresh = true) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await operation();
      if (refresh) await client.invalidateQueries({ queryKey: [surveyQueryKey] });
      if (success) setMessage(success);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作未完成，请重试。');
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const ask: AskSurvey = (title, description, operation, success, refresh) => {
    setError('');
    setConfirmation({ title, description, operation, success, refresh });
  };
  useEffect(() => {
    setMessage('');
    setError('');
  }, [section, survey]);
  const ready = !!templates.data;
  return (
    <section className="survey-workspace" aria-label="回访调查">
      <WorkspaceHeader
        group={surveyWorkspaceGroup}
        title={surveyWorkspaceEntries[section].label}
        description="创建问卷、生成调查链接和查看回收情况。链接需导出后由工作人员自行发送。"
      />
      <Notice>{message}</Notice>
      {error && !confirmation && (
        <p className="react-error" role="alert">
          {error}
        </p>
      )}
      {!ready && <SurveyQueryState pending={templates.isPending} error={templates.error} />}
      {templates.error && (
        <button
          data-track="staff.surveys.reload"
          type="button"
          onClick={() => void client.invalidateQueries({ queryKey: [surveyQueryKey] })}
        >
          重新加载
        </button>
      )}
      {ready && (
        <>
          <div className="survey-stack" hidden={section !== 'settings'}>
            <SurveySettings
              templates={items}
              manages={campuses}
              canExport={canExport}
              writable={CAMPUSES.every((campus) => campuses.includes(campus))}
              run={run}
              ask={ask}
              navigate={onNavigate}
              notify={notify}
            />
          </div>
          {section === 'records' && (
            <SurveyAssignments
              key={survey}
              survey={survey}
              templates={items}
              manages={campuses}
              canExport={canExport}
              responseCampuses={templates.data?.responseCampuses ?? []}
              run={run}
              ask={ask}
            />
          )}
          {section === 'responses' && (
            <SurveyResponses
              key={survey}
              survey={survey}
              templates={items}
              analytics={staffPermission(user, 'survey.analytics.read')}
              answers={canReadAnswers}
              canExport={canExport}
              ask={ask}
            />
          )}
        </>
      )}
      {confirmation && (
        <Modal
          title={confirmation.title}
          onClose={() => setConfirmation(null)}
          dismissible={!busy}
          compact
          footer={
            <div className="field-actions">
              <button
                data-track="staff.surveys.confirm.cancel"
                type="button"
                disabled={busy}
                onClick={() => setConfirmation(null)}
              >
                取消
              </button>
              <button
                data-track="staff.surveys.confirm.apply"
                type="button"
                className="field-primary"
                disabled={busy}
                onClick={async () => {
                  if (await run(confirmation.operation, confirmation.success, confirmation.refresh))
                    setConfirmation(null);
                }}
              >
                {busy ? '处理中…' : '确认'}
              </button>
            </div>
          }
        >
          <p>{confirmation.description}</p>
          {error && (
            <p className="react-error" role="alert">
              {error}
            </p>
          )}
        </Modal>
      )}
    </section>
  );
}
