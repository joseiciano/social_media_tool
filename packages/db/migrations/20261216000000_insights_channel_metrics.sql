-- migrate:up
CREATE TABLE channel_metric_plan (
	channel_id uuid PRIMARY KEY REFERENCES channel (id) ON DELETE CASCADE,
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	state text NOT NULL CHECK (state IN ('pending', 'blocked')),
	reason text,
	due_at timestamptz NOT NULL,
	attempt integer NOT NULL DEFAULT 0,
	attempt_started_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE channel_metric_sample (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	channel_id uuid NOT NULL REFERENCES channel (id) ON DELETE CASCADE,
	day date NOT NULL,
	captured_at timestamptz NOT NULL,
	followers bigint,
	audience jsonb,
	UNIQUE (channel_id, day)
);

CREATE INDEX channel_metric_sample_channel_idx
	ON channel_metric_sample (workspace_id, channel_id, captured_at DESC);

-- migrate:down
DROP TABLE channel_metric_sample;
DROP TABLE channel_metric_plan;
