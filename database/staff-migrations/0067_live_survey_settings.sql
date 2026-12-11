-- Keep the wording associated with submitted answers, while public links use current survey content.
ALTER TABLE survey_response_revisions ADD COLUMN definition_id TEXT REFERENCES survey_versions(id);
ALTER TABLE survey_responses ADD COLUMN definition_id TEXT REFERENCES survey_versions(id);
UPDATE survey_response_revisions SET definition_id=(SELECT version_id FROM survey_assignments WHERE id=response_id);
UPDATE survey_responses SET definition_id=(SELECT version_id FROM survey_assignments a WHERE a.id=survey_responses.id);

DROP TRIGGER survey_response_current;
CREATE TRIGGER survey_response_current AFTER INSERT ON survey_response_revisions BEGIN
  INSERT INTO survey_responses(id,answers_json,scores_json,first_submitted_at,last_submitted_at,submission_count,locked_at,definition_id)
  SELECT NEW.response_id,NEW.answers_json,NEW.scores_json,NEW.submitted_at,NEW.submitted_at,NEW.revision,
    CASE v.submission_policy WHEN 'submit_once' THEN NEW.submitted_at END,v.id
  FROM survey_assignments a JOIN survey_versions v ON v.id=coalesce(NEW.definition_id,a.version_id)
  WHERE a.id=NEW.response_id AND v.survey_id=a.survey_id
  ON CONFLICT(id) DO UPDATE SET answers_json=excluded.answers_json,scores_json=excluded.scores_json,
    last_submitted_at=excluded.last_submitted_at, submission_count=excluded.submission_count,
    locked_at=coalesce(survey_responses.locked_at,excluded.locked_at), definition_id=excluded.definition_id;
  UPDATE survey_assignments SET submitted_at=NEW.submitted_at WHERE id=NEW.response_id;
END;

CREATE TRIGGER survey_campaign_expiry_sync AFTER UPDATE OF expires_at ON survey_campaigns
WHEN NEW.expires_at<>OLD.expires_at
BEGIN
  UPDATE survey_assignments SET expires_at=NEW.expires_at,revision=revision+1 WHERE campaign_id=NEW.id;
END;
