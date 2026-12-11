CREATE TABLE learner_material_opens (
  activity_day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  material_id TEXT NOT NULL,
  PRIMARY KEY (activity_day, user_id, material_id)
) WITHOUT ROWID;

CREATE INDEX idx_learner_opens_material_day ON learner_material_opens(material_id, activity_day);
CREATE INDEX idx_learning_progress_completed_at ON learning_progress(completed_at);
CREATE INDEX idx_learning_progress_material_completed ON learning_progress(material_id, completed_at);
