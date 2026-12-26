CREATE INDEX idx_members_name_id ON members(name,id);
DROP INDEX idx_members_name;

CREATE INDEX idx_audit_repair_handling_actor ON audit_events(actor_member_id)
  WHERE actor_member_id IS NOT NULL AND action IN ('repairs.started','repairs.transferred');
