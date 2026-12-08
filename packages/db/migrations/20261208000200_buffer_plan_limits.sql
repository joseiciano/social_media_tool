-- migrate:up
ALTER TABLE provider_credential
	ADD COLUMN plan_limits jsonb,
	ADD COLUMN plan_limits_at timestamptz;

-- migrate:down
ALTER TABLE provider_credential
	DROP COLUMN plan_limits_at,
	DROP COLUMN plan_limits;
