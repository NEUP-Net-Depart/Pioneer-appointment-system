-- Keep the existing 32-character column for links issued before this migration.
ALTER TABLE survey_assignments ADD COLUMN short_code TEXT
  CHECK(short_code IS NULL OR (length(short_code)=6 AND short_code NOT GLOB '*[^0-9a-z]*'));
CREATE UNIQUE INDEX idx_survey_assignment_short_code ON survey_assignments(short_code)
  WHERE short_code IS NOT NULL;

-- Keep retired values without a survey or work-order reference so an old
-- short link can never be reassigned, even if its questionnaire was deleted.
CREATE TABLE survey_reserved_short_codes (
  code TEXT PRIMARY KEY NOT NULL
);
CREATE TRIGGER survey_short_code_insert BEFORE INSERT ON survey_assignments
WHEN NEW.short_code IS NOT NULL
BEGIN
  INSERT INTO survey_reserved_short_codes(code) VALUES(NEW.short_code);
END;
CREATE TRIGGER survey_short_code_rotate BEFORE UPDATE OF short_code ON survey_assignments
WHEN NEW.short_code IS NOT NULL
BEGIN
  INSERT INTO survey_reserved_short_codes(code) VALUES(NEW.short_code);
END;
