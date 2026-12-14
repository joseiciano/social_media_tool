-- migrate:up
CREATE TABLE post (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	channel_id uuid NOT NULL REFERENCES channel (id) ON DELETE CASCADE,
	video_id uuid REFERENCES video (id) ON DELETE SET NULL,
	video_name text NOT NULL,
	caption text NOT NULL,
	options jsonb NOT NULL DEFAULT '{}'::jsonb,
	scheduled_at timestamptz NOT NULL,
	status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'publishing', 'published', 'failed', 'cancelled')),
	version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
	idempotency_key text NOT NULL DEFAULT gen_random_uuid()::text,
	submission_id uuid NOT NULL,
	attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
	error_kind text CHECK (error_kind IN ('check_failed', 'permanent', 'reconnect_needed', 'unknown_outcome', 'stopped', 'video_missing')),
	error_message text,
	external_post_id text,
	external_url text,
	published_at timestamptz,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT post_idempotency_key_key UNIQUE (idempotency_key),
	CONSTRAINT post_submission_channel_key UNIQUE (submission_id, channel_id),
	CONSTRAINT post_published_has_external_post_id CHECK (status <> 'published' OR external_post_id IS NOT NULL)
);

CREATE INDEX post_workspace_id_scheduled_at_idx ON post (workspace_id, scheduled_at);
CREATE INDEX post_channel_id_status_idx ON post (channel_id, status);
CREATE INDEX post_video_id_status_idx ON post (video_id, status);
CREATE INDEX post_channel_id_published_at_idx ON post (channel_id, published_at) WHERE status = 'published';

-- migrate:down
DROP TABLE post;
