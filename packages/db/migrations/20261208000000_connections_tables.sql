-- migrate:up
CREATE TABLE provider_credential (
	id uuid PRIMARY KEY,
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	provider text NOT NULL,
	external_account_id text NOT NULL,
	status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconnect_needed')),
	status_reason text,
	secret bytea NOT NULL,
	secret_key_id text NOT NULL,
	access_expires_at timestamptz,
	refresh_expires_at timestamptz,
	scopes text[] NOT NULL DEFAULT '{}',
	version integer NOT NULL DEFAULT 1,
	last_refreshed_at timestamptz,
	last_used_at timestamptz,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	UNIQUE (workspace_id, provider, external_account_id)
);

CREATE TABLE channel (
	id uuid PRIMARY KEY,
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	profile_id uuid NOT NULL REFERENCES profile (id) ON DELETE RESTRICT,
	platform text NOT NULL,
	external_account_id text NOT NULL,
	handle text NOT NULL,
	display_name text NOT NULL,
	publish_via text NOT NULL CHECK (publish_via IN ('api', 'buffer')),
	credential_id uuid NOT NULL REFERENCES provider_credential (id) ON DELETE RESTRICT,
	vendor_channel_id text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	UNIQUE (workspace_id, platform, external_account_id),
	CHECK (platform <> 'buffer')
);

CREATE INDEX channel_workspace_id_idx ON channel (workspace_id);
CREATE INDEX channel_profile_id_idx ON channel (profile_id);
CREATE INDEX channel_credential_id_idx ON channel (credential_id);
CREATE INDEX provider_credential_workspace_id_idx ON provider_credential (workspace_id);

CREATE FUNCTION channel_check_credential() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	credential_provider text;
	credential_workspace_id uuid;
BEGIN
	SELECT provider, workspace_id INTO credential_provider, credential_workspace_id
	FROM provider_credential WHERE id = NEW.credential_id;

	IF credential_workspace_id IS DISTINCT FROM NEW.workspace_id THEN
		RAISE EXCEPTION 'channel credential belongs to another workspace'
			USING ERRCODE = '23514', CONSTRAINT = 'channel_credential_workspace_check';
	END IF;
	IF NEW.publish_via = 'api' AND credential_provider IS DISTINCT FROM NEW.platform THEN
		RAISE EXCEPTION 'api channel needs a credential of its own platform'
			USING ERRCODE = '23514', CONSTRAINT = 'channel_credential_provider_check';
	END IF;
	IF NEW.publish_via = 'buffer' AND credential_provider IS DISTINCT FROM 'buffer' THEN
		RAISE EXCEPTION 'buffer channel needs a buffer credential'
			USING ERRCODE = '23514', CONSTRAINT = 'channel_credential_provider_check';
	END IF;
	RETURN NEW;
END;
$$;

CREATE TRIGGER channel_check_credential
BEFORE INSERT OR UPDATE OF workspace_id, platform, publish_via, credential_id ON channel
FOR EACH ROW
EXECUTE FUNCTION channel_check_credential();

CREATE TABLE oauth_attempt (
	state_hash text PRIMARY KEY,
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	user_id text NOT NULL,
	provider text NOT NULL,
	intent text NOT NULL CHECK (intent IN ('connect', 'reconnect', 'switch_to_api', 'connect_buffer')),
	profile_id uuid,
	platform text,
	channel_id uuid,
	staged_changes jsonb,
	pending bytea,
	expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
	created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX oauth_attempt_workspace_id_idx ON oauth_attempt (workspace_id);

CREATE TABLE account_choice (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	user_id text NOT NULL,
	credential_id uuid NOT NULL REFERENCES provider_credential (id) ON DELETE CASCADE,
	profile_id uuid NOT NULL,
	platform text,
	candidates jsonb NOT NULL,
	expires_at timestamptz NOT NULL DEFAULT now() + interval '30 minutes',
	created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX account_choice_workspace_id_idx ON account_choice (workspace_id);
CREATE INDEX account_choice_credential_id_idx ON account_choice (credential_id);

-- migrate:down
DROP TABLE account_choice;
DROP TABLE oauth_attempt;
DROP TRIGGER channel_check_credential ON channel;
DROP FUNCTION channel_check_credential();
DROP TABLE channel;
DROP TABLE provider_credential;
