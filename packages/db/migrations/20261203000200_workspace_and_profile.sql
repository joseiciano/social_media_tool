-- migrate:up
CREATE TABLE workspace (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	owner_user_id text NOT NULL UNIQUE REFERENCES "user" (id) ON DELETE CASCADE,
	name text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	deletion_requested_at timestamptz
);

CREATE TABLE profile (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
	name text NOT NULL,
	color text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX profile_workspace_id_lower_name_key ON profile (workspace_id, lower(name));

CREATE FUNCTION create_workspace_for_user() RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
	new_workspace_id uuid;
BEGIN
	INSERT INTO workspace (owner_user_id, name)
	VALUES (NEW.id, 'My workspace')
	RETURNING id INTO new_workspace_id;

	INSERT INTO profile (workspace_id, name, color)
	VALUES (new_workspace_id, 'My content', 'emerald');

	RETURN NEW;
END;
$$;

CREATE TRIGGER create_workspace_for_user
AFTER INSERT ON "user"
FOR EACH ROW
EXECUTE FUNCTION create_workspace_for_user();

-- migrate:down
DROP TRIGGER create_workspace_for_user ON "user";
DROP FUNCTION create_workspace_for_user();
DROP TABLE profile;
DROP TABLE workspace;
