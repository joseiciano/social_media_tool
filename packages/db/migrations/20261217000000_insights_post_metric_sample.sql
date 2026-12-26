-- migrate:up
CREATE TABLE post_metric_sample (
	post_id uuid NOT NULL REFERENCES post (id) ON DELETE CASCADE,
	sample_key text NOT NULL CHECK (sample_key IN ('1h', '24h', '7d', '30d')),
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	channel_id uuid NOT NULL REFERENCES channel (id) ON DELETE CASCADE,
	external_post_id text NOT NULL,
	published_at timestamptz NOT NULL,
	due_at timestamptz NOT NULL,
	state text NOT NULL CHECK (state IN ('pending', 'blocked', 'done', 'skipped')),
	reason text,
	attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
	attempt_started_at timestamptz NOT NULL DEFAULT now(),
	captured_at timestamptz,
	views bigint,
	likes bigint,
	comments bigint,
	shares bigint,
	watch_minutes double precision,
	average_view_seconds double precision,
	average_view_percent double precision,
	PRIMARY KEY (post_id, sample_key),
	CONSTRAINT post_metric_sample_done_has_captured_at CHECK (state <> 'done' OR captured_at IS NOT NULL)
);

CREATE INDEX post_metric_sample_channel_idx
	ON post_metric_sample (workspace_id, channel_id, published_at);

CREATE INDEX post_metric_sample_due_idx
	ON post_metric_sample (state, due_at)
	WHERE state IN ('pending', 'blocked');

-- migrate:down
DROP TABLE post_metric_sample;
