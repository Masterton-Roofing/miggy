ALTER TABLE jobs ADD COLUMN report_commit_sha TEXT;
ALTER TABLE jobs ADD COLUMN findings_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN inspected_files_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN error_message TEXT;
ALTER TABLE jobs ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_jobs_delivery_status ON jobs(delivery_id, status);
