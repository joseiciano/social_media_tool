-- migrate:up
ALTER TABLE profile ADD CONSTRAINT profile_id_workspace_id_key UNIQUE (id, workspace_id);

ALTER TABLE channel DROP CONSTRAINT channel_profile_id_fkey;
ALTER TABLE channel ADD CONSTRAINT channel_profile_workspace_fkey
	FOREIGN KEY (profile_id, workspace_id) REFERENCES profile (id, workspace_id) ON DELETE RESTRICT;

-- migrate:down
ALTER TABLE channel DROP CONSTRAINT channel_profile_workspace_fkey;
ALTER TABLE channel ADD CONSTRAINT channel_profile_id_fkey
	FOREIGN KEY (profile_id) REFERENCES profile (id) ON DELETE RESTRICT;
ALTER TABLE profile DROP CONSTRAINT profile_id_workspace_id_key;
