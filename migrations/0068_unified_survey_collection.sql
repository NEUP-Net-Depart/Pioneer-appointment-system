-- Apply a questionnaire's deadline to its existing links on explicit settings changes.
-- Historical closed/archived records keep their original metadata and cannot be reopened.
CREATE INDEX idx_survey_assignment_survey_appointment ON survey_assignments(survey_id,appointment_id);
DROP TRIGGER survey_campaign_expiry_sync;
CREATE TRIGGER survey_campaign_expiry_sync AFTER UPDATE OF expires_at ON survey_campaigns
WHEN NEW.expires_at<>OLD.expires_at AND EXISTS(SELECT 1 FROM survey_campaign_settings WHERE campaign_id=NEW.id)
BEGIN
  UPDATE survey_assignments SET expires_at=NEW.expires_at,revision=revision+1
  WHERE survey_id=(SELECT survey_id FROM survey_campaign_settings WHERE campaign_id=NEW.id)
    AND expires_at<>NEW.expires_at
    AND NOT EXISTS(SELECT 1 FROM survey_campaigns c WHERE c.id=survey_assignments.campaign_id AND c.status IN ('closed','archived'));
END;

CREATE TRIGGER survey_campaign_expiry_initial AFTER INSERT ON survey_campaigns
WHEN EXISTS (SELECT 1 FROM survey_campaign_settings WHERE campaign_id=NEW.id)
BEGIN
  UPDATE survey_assignments SET expires_at=NEW.expires_at,revision=revision+1
  WHERE survey_id=(SELECT survey_id FROM survey_campaign_settings WHERE campaign_id=NEW.id)
    AND expires_at<>NEW.expires_at
    AND NOT EXISTS(SELECT 1 FROM survey_campaigns c WHERE c.id=survey_assignments.campaign_id AND c.status IN ('closed','archived'));
END;
