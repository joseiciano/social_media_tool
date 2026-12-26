-- migrate:up
CREATE TABLE video (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	profile_id uuid NOT NULL,
	name text NOT NULL,
	status text NOT NULL CHECK (status IN ('uploading', 'ready')),
	r2_key text NOT NULL,
	upload_id text,
	part_size_bytes integer NOT NULL,
	size_bytes bigint NOT NULL CHECK (size_bytes > 0),
	container text,
	video_codec text,
	audio_codec text,
	duration_seconds double precision,
	width integer,
	height integer,
	frame_rate double precision,
	created_at timestamptz NOT NULL DEFAULT now(),
	ready_at timestamptz,
	CONSTRAINT video_profile_workspace_fkey
		FOREIGN KEY (profile_id, workspace_id) REFERENCES profile (id, workspace_id) ON DELETE RESTRICT,
	CONSTRAINT video_ready_has_metadata CHECK (
		status <> 'ready' OR (
			container IS NOT NULL
			AND video_codec IS NOT NULL
			AND duration_seconds IS NOT NULL
			AND width IS NOT NULL
			AND height IS NOT NULL
			AND ready_at IS NOT NULL
		)
	)
);

CREATE INDEX video_workspace_id_profile_id_idx ON video (workspace_id, profile_id);

-- migrate:down
DROP TABLE video;
