import { describe, expect, it, vi } from "vitest";
import { refuseIfMisconfigured } from "./config-guard";

const kv = { get: () => null, put: () => null };
const r2 = { get: () => null, put: () => null, head: () => null };
const full = {
	DATABASE_URL: "postgres://u:pw@h/db",
	BETTER_AUTH_SECRET: "top-secret-value",
	BETTER_AUTH_URL: "https://app.example.test",
	TOKEN_ENCRYPTION_KEY: "ZGV2LW9ubHktbm90LWEtc2VjcmV0LWtleS0wMTIzNDU=",
	MEDIA_LINK_KEY: "ZGV2LW9ubHktbWVkaWEtbGluay1rZXktMDEyMzQ1Njc=",
	LEGAL_OPERATOR_NAME: "Example Operator",
	LEGAL_CONTACT_EMAIL: "contact@example.com",
	MEDIA: r2,
	HEARTBEAT_KV: kv,
	NOOP_WORKFLOW: { create: () => null, get: () => null },
	ACCOUNT_DELETION_WORKFLOW: { create: () => null, get: () => null },
	CREDENTIAL_RELEASE_WORKFLOW: { create: () => null, get: () => null },
	CREDENTIAL_EXPIRY_WORKFLOW: { create: () => null, get: () => null },
	PUBLISH_POST_WORKFLOW: { create: () => null, get: () => null },
	CHANNEL_METRICS_WORKFLOW: { create: () => null, get: () => null },
	POST_METRICS_WORKFLOW: { create: () => null, get: () => null },
	JOBS: { fetch: () => null },
	AUTH_IP_LIMIT: { limit: () => null },
	SIGNIN_EMAIL_LIMIT: { limit: () => null },
};

describe("refuseIfMisconfigured", () => {
	it("lets a full env through", () => {
		expect(refuseIfMisconfigured(full, "r1")).toBeNull();
	});

	it("returns 500 naming a missing variable and logs one JSON line without values", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const { DATABASE_URL: _omit, ...env } = full;
		const response = refuseIfMisconfigured(env, "req-1");
		expect(response?.status).toBe(500);
		const body = await response?.text();
		expect(body).toContain("DATABASE_URL");
		expect(body).not.toContain("top-secret-value");
		expect(log).toHaveBeenCalledTimes(1);
		const line = String(log.mock.calls[0]?.[0]);
		expect(JSON.parse(line)).toMatchObject({
			msg: "config_invalid",
			requestId: "req-1",
			missing: ["DATABASE_URL"],
		});
		expect(line).not.toContain("top-secret-value");
		log.mockRestore();
	});

	it("names a missing secret", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { BETTER_AUTH_SECRET: _omit, ...env } = full;
		const response = refuseIfMisconfigured(env, "r2");
		expect(await response?.text()).toContain("BETTER_AUTH_SECRET");
	});

	it("names a missing binding", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { HEARTBEAT_KV: _omit, ...env } = full;
		const response = refuseIfMisconfigured(env, "r3");
		expect(await response?.text()).toContain("HEARTBEAT_KV");
	});
});
