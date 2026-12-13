-- migrate:up
CREATE TABLE video_public_link (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	video_id uuid NOT NULL REFERENCES video (id) ON DELETE CASCADE,
	owner_key text NOT NULL CHECK (char_length(owner_key) BETWEEN 1 AND 200),
	label text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	expires_at timestamptz NOT NULL,
	CONSTRAINT video_public_link_video_owner_key UNIQUE (video_id, owner_key)
);

CREATE INDEX video_public_link_workspace_id_owner_key_idx ON video_public_link (workspace_id, owner_key);

-- migrate:down
DROP TABLE video_public_link;
