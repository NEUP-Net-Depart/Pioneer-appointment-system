-- Every questionnaire owns one batch ID, even before it has a published version.
CREATE TABLE survey_campaign_settings (
  survey_id TEXT PRIMARY KEY NOT NULL REFERENCES surveys(id),
  campaign_id TEXT NOT NULL UNIQUE
);

-- Keep existing IDs and responses intact. Prefer an in-use batch when a survey
-- predates the one-to-one workflow. Other batches remain accessible as history.
INSERT INTO survey_campaign_settings(survey_id,campaign_id)
SELECT s.id,coalesce((
  SELECT c.id FROM survey_campaigns c JOIN survey_versions v ON v.id=c.version_id
  WHERE v.survey_id=s.id
  ORDER BY CASE c.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'draft' THEN 2 WHEN 'closed' THEN 3 ELSE 4 END,
    c.created_at DESC,c.id LIMIT 1
),s.id) FROM surveys s;

CREATE TRIGGER survey_campaign_owner_insert BEFORE INSERT ON survey_campaigns
WHEN NOT EXISTS (
  SELECT 1 FROM survey_campaign_settings x JOIN survey_versions v ON v.survey_id=x.survey_id
  WHERE x.campaign_id=NEW.id AND v.id=NEW.version_id
)
BEGIN
  SELECT RAISE(ABORT,'SURVEY_CAMPAIGN_OWNER');
END;

CREATE TRIGGER survey_campaign_owner_update BEFORE UPDATE OF version_id ON survey_campaigns
WHEN NEW.version_id<>OLD.version_id AND NOT EXISTS (
  SELECT 1 FROM survey_campaign_settings x JOIN survey_versions v ON v.survey_id=x.survey_id
  WHERE x.campaign_id=NEW.id AND v.id=NEW.version_id
)
BEGIN
  SELECT RAISE(ABORT,'SURVEY_CAMPAIGN_OWNER');
END;
