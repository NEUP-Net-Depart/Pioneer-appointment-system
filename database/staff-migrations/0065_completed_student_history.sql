CREATE INDEX idx_completed_student_history ON appointments(student_id, campus)
  WHERE status='completed';

CREATE INDEX idx_repair_audit_appointment ON audit_events(json_extract(source_ref,'$.id'))
  WHERE substr(action,1,8)='repairs.' COLLATE NOCASE AND json_valid(source_ref);
