CREATE INDEX penalty_team_threshold_idx ON penalty_rules(team_id, threshold);
CREATE INDEX tasks_team_deleted_order_idx ON tasks(team_id, deleted_at, type, sort_key, created_at, id);
