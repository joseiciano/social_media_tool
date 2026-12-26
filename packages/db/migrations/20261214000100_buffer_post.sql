-- migrate:up
CREATE TABLE buffer_post (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	channel_id uuid REFERENCES channel (id) ON DELETE SET NULL,
	credential_id uuid REFERENCES provider_credential (id) ON DELETE SET NULL,
	buffer_post_id text NOT NULL,
	status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'error', 'deleted')),
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	CONSTRAINT buffer_post_workspace_buffer_post_key UNIQUE (workspace_id, buffer_post_id)
);

CREATE INDEX buffer_post_workspace_id_status_idx ON buffer_post (workspace_id, status);
CREATE INDEX buffer_post_channel_id_idx ON buffer_post (channel_id);
CREATE INDEX buffer_post_credential_id_idx ON buffer_post (credential_id);

-- migrate:down
DROP TABLE buffer_post;
