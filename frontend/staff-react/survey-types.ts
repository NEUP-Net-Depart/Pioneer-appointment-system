import type {
  SurveyAnswers,
  SurveyAssignmentStatus,
  SurveyCollectionStatus,
  SurveyDefinition
} from '../../shared/surveys.ts';
import type { AppointmentStatus } from '../../shared/appointment-types.ts';

export interface SurveyTemplate {
  id: string;
  code: string;
  name: string;
  status: 'draft' | 'active' | 'archived';
  revision: number;
  definition: SurveyDefinition;
  pendingDefinition?: SurveyDefinition;
  collection: SurveyCollectionSettings | null;
}
export interface SurveyCollectionSettings {
  configured: boolean;
  canManage: boolean;
  campuses: string[];
  status: SurveyCollectionStatus;
  expires_at: string | null;
  opened_at: string | null;
  closed_at: string | null;
  revision: number;
}
export interface SurveyAssignment {
  id: string;
  appointment_id: string;
  repair_number: string | null;
  campus: string;
  survey_code: string;
  survey_name: string;
  collection_status: SurveyCollectionStatus | null;
  status: SurveyAssignmentStatus;
  created_at: string;
  expires_at: string;
  first_opened_at: string | null;
  last_opened_at: string | null;
  opened_count: number;
  submitted_at: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
  revision: number;
}
export interface SurveyAppointment {
  id: string;
  repair_number: string | null;
  date: string;
  campus: string;
  status: AppointmentStatus;
}
export interface SurveyFilters {
  [key: string]: string;
  survey: string;
  appointment: string;
  status: string;
  from: string;
  to: string;
}
export interface AssignmentPreview {
  count: number;
  sample: Pick<SurveyAppointment, 'id' | 'campus'>[];
  duplicates: { id: string; appointment_id: string }[];
}
export interface SurveyStats {
  issued: number;
  opened: number;
  submitted: number;
  ratings: {
    survey_code: string;
    title: string;
    question_id: string;
    score: number;
    count: number;
  }[];
}
export interface SurveyDetail {
  answers: SurveyAnswers;
  definition: SurveyDefinition;
  first_submitted_at: string;
  last_submitted_at: string;
  submission_count: number;
  locked_at: string | null;
}
export interface SurveyComment {
  id: string;
  survey_code: string;
  question_id: string;
  title: string;
  answer: string;
  submitted_at: string;
}
export type SurveyPage<T> = { items: T[]; next: number | null };
const collectionStatusLabels: Record<SurveyCollectionStatus, string> = {
  draft: '未开放',
  active: '开放填写中',
  paused: '未开放',
  closed: '未开放',
  archived: '已归档'
};
export const surveyStatusLabel = (survey: SurveyTemplate) =>
  survey.status === 'archived' || survey.collection?.status === 'archived'
    ? '已归档'
    : survey.status === 'draft'
      ? '草稿'
      : survey.collection
        ? collectionStatusLabels[survey.collection.status]
        : '—';
export const assignmentStatusLabels: Record<SurveyAssignmentStatus, string> = {
  ready: '未访问',
  opened: '待提交',
  submitted: '已提交',
  revoked: '已失效',
  draft: '未开放',
  error: '异常'
};
export const emptySurveyFilters: SurveyFilters = {
  survey: '',
  appointment: '',
  status: '',
  from: '',
  to: ''
};
