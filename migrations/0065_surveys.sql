CREATE TABLE surveys (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK(length(code)=6 AND code NOT GLOB '*[^0-9]*'),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','archived')),
  current_version_id TEXT REFERENCES survey_versions(id),
  draft_json TEXT CHECK(draft_json IS NULL OR json_valid(draft_json)),
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE survey_versions (
  id TEXT PRIMARY KEY,
  survey_id TEXT NOT NULL REFERENCES surveys(id),
  version INTEGER NOT NULL CHECK(version>0),
  title TEXT NOT NULL, description TEXT NOT NULL, completion_message TEXT NOT NULL,
  definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),
  submission_policy TEXT NOT NULL CHECK(submission_policy IN ('replace_latest','submit_once')),
  published_at TEXT NOT NULL, published_by TEXT NOT NULL REFERENCES members(id),
  UNIQUE(survey_id,version), UNIQUE(id,survey_id)
);
CREATE TRIGGER survey_version_frozen BEFORE UPDATE ON survey_versions BEGIN
  SELECT RAISE(ABORT,'SURVEY_VERSION_FROZEN');
END;

CREATE TABLE survey_campaigns (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  version_id TEXT NOT NULL REFERENCES survey_versions(id),
  campuses_json TEXT NOT NULL CHECK(json_valid(campuses_json)),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','paused','closed','archived')),
  expires_at TEXT NOT NULL, opened_at TEXT, closed_at TEXT, closed_by TEXT REFERENCES members(id),
  created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES members(id), revision INTEGER NOT NULL DEFAULT 0,
  UNIQUE(id,version_id)
);

CREATE TABLE survey_assignments (
  id TEXT PRIMARY KEY,
  campaign_id TEXT,
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  survey_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  assignment_code TEXT NOT NULL UNIQUE CHECK(length(assignment_code)=32 AND assignment_code NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES members(id),
  expires_at TEXT NOT NULL, first_opened_at TEXT, last_opened_at TEXT,
  opened_count INTEGER NOT NULL DEFAULT 0, submitted_at TEXT,
  revoked_at TEXT, revoked_by TEXT REFERENCES members(id), revoke_reason TEXT, revoke_operation TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(version_id,survey_id) REFERENCES survey_versions(id,survey_id),
  FOREIGN KEY(campaign_id,version_id) REFERENCES survey_campaigns(id,version_id),
  UNIQUE(campaign_id,appointment_id,version_id)
);
CREATE INDEX idx_survey_assignment_order ON survey_assignments(created_at DESC,id DESC);
CREATE INDEX idx_survey_assignment_appointment ON survey_assignments(appointment_id,version_id);
CREATE INDEX idx_survey_assignment_version ON survey_assignments(version_id,created_at);

CREATE TABLE survey_responses (
  id TEXT PRIMARY KEY REFERENCES survey_assignments(id),
  answers_json TEXT NOT NULL CHECK(json_valid(answers_json)),
  scores_json TEXT NOT NULL CHECK(json_valid(scores_json)),
  first_submitted_at TEXT NOT NULL, last_submitted_at TEXT NOT NULL,
  submission_count INTEGER NOT NULL CHECK(submission_count>0), locked_at TEXT
);
CREATE TABLE survey_response_revisions (
  response_id TEXT NOT NULL REFERENCES survey_responses(id) DEFERRABLE INITIALLY DEFERRED,
  revision INTEGER NOT NULL CHECK(revision>0),
  request_id TEXT NOT NULL, payload_hash TEXT NOT NULL,
  answers_json TEXT NOT NULL CHECK(json_valid(answers_json)),
  scores_json TEXT NOT NULL CHECK(json_valid(scores_json)), submitted_at TEXT NOT NULL,
  PRIMARY KEY(response_id,revision), UNIQUE(response_id,request_id)
);

-- Keep current answer and submission time consistent with each committed revision.
CREATE TRIGGER survey_response_current AFTER INSERT ON survey_response_revisions BEGIN
  INSERT INTO survey_responses(id,answers_json,scores_json,first_submitted_at,last_submitted_at,submission_count,locked_at)
  SELECT NEW.response_id,NEW.answers_json,NEW.scores_json,NEW.submitted_at,NEW.submitted_at,NEW.revision,
    CASE v.submission_policy WHEN 'submit_once' THEN NEW.submitted_at END
  FROM survey_assignments a JOIN survey_versions v ON v.id=a.version_id WHERE a.id=NEW.response_id
  ON CONFLICT(id) DO UPDATE SET answers_json=excluded.answers_json,scores_json=excluded.scores_json,
    last_submitted_at=excluded.last_submitted_at,submission_count=excluded.submission_count;
  UPDATE survey_assignments SET submitted_at=NEW.submitted_at WHERE id=NEW.response_id;
END;

INSERT INTO permission_definitions(code,module_code,name,description,scope_kinds,sensitive) VALUES
 ('survey.read','surveys','查看回访调查','查看问卷、批次与授权校区的调查进度','["campus"]',0),
 ('survey.manage','surveys','管理回访调查','维护问卷、批次和授权校区的调查链接；全站问卷编辑需要全部校区权限','["campus"]',0),
 ('survey.response.read','surveys','查看回访回答','查看授权校区的回答与自由文本','["campus"]',1),
 ('survey.analytics.read','surveys','查看回访统计','查看授权校区的回收汇总与评分分布','["campus"]',0),
 ('survey.export','surveys','导出回访调查','导出授权校区的链接、联系邮箱或当前回答','["campus"]',1);
INSERT INTO role_grants(id,role_id,permission_code,scope_spec)
 SELECT 'grant-superadmin-'||p.code,r.id,p.code,'{"all":true}' FROM roles r CROSS JOIN permission_definitions p
 WHERE r.code='superadmin' AND p.module_code='surveys';
