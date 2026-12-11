export const surveyManifest = {
  code: 'surveys',
  version: '1.0.0',
  contractVersion: '1',
  requiredSchemaVersion: '0069',
  dependencies: ['identity@1', 'authorization@1', 'repairs@1', 'audit@1'],
  releaseState: 'ready',
  permissions: [
    'survey.read',
    'survey.manage',
    'survey.response.read',
    'survey.analytics.read',
    'survey.export'
  ],
  routes: ['/api/surveys', '/api/survey-assignments', '/api/survey-responses'],
  navigation: [
    { id: 'surveys', path: '/staff/surveys', title: '回访调查', permission: 'survey.read' }
  ],
  attendancePolicies: [],
  workbenchProviders: [],
  reports: ['survey.recovery'],
  auditActions: [
    'survey.created',
    'survey.edited',
    'survey.deleted',
    'survey.enabled',
    'survey.campaign.configured',
    'survey.campaign.activated',
    'survey.campaign.resumed',
    'survey.campaign.paused',
    'survey.assignment.created',
    'survey.assignment.revoked',
    'survey.assignment.regenerated',
    'survey.response.viewed',
    'survey.exported'
  ]
};
