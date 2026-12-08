import { describe, expect, it } from "vitest";
import {
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { fakeAdapter } from "./adapter";
import { makeFakeAuthorizationCode } from "./authorization";
import { listFakeCalls } from "./calls";
import { FakePlatformDisabledError } from "./enabled";
import { setFakeFaults } from "./faults";
import {
	devEnv,
	fakeChannel,
	fakeCred,
	fakeCtx,
	fakePublishInput,
	setFault,
} from "./test-support";

describe("fake adapter: authorization", () => {
	it("begins at the dev sign-in page with the redirect uri and state", async () => {
		const begin = await fakeAdapter.beginAuthorization(fakeCtx(), {
			redirectUri: "http://localhost:5173/connect/fake/callback",
			state: "st1",
		});
		const url = new URL(begin.url);
		expect(url.pathname).toBe("/__dev/fake-oauth/authorize");
		expect(url.searchParams.get("state")).toBe("st1");
		expect(url.searchParams.get("redirect_uri")).toBe(
			"http://localhost:5173/connect/fake/callback",
		);
		expect(begin.state).toBe("st1");
	});

	it("completes with tokens that expire in one hour", async () => {
		const now = new Date("2026-12-08T10:00:00Z");
		const code = makeFakeAuthorizationCode({ handle: "ada", accounts: 3 });
		const { credential } = await fakeAdapter.completeAuthorization(
			fakeCtx({ now: () => now }),
			{
				redirectUri: "x",
				params: new URLSearchParams({ code, state: "s" }),
				pending: null,
			},
		);
		expect(credential.externalAccountId).toBe("ada");
		expect(credential.accessExpiresAt).toEqual(
			new Date("2026-12-08T11:00:00Z"),
		);
		expect(credential.secret.accountCount).toBe(3);
		expect(credential.secret.refreshToken).toMatch(/^fake-rt-/);
	});

	it.each([
		["a denied sign-in", new URLSearchParams({ error: "access_denied" })],
		["a missing code", new URLSearchParams()],
		["a code from elsewhere", new URLSearchParams({ code: "abc" })],
		["a malformed code", new URLSearchParams({ code: "fake-code.!!!" })],
	])("rejects %s with a permanent error", async (_label, params) => {
		await expect(
			fakeAdapter.completeAuthorization(fakeCtx(), {
				redirectUri: "x",
				params,
				pending: null,
			}),
		).rejects.toBeInstanceOf(PermanentError);
	});

	it("lists one account per requested account", async () => {
		const accounts = await fakeAdapter.listAccounts(
			fakeCtx(),
			fakeCred(),
			"fake",
		);
		expect(accounts.map((a) => a.externalAccountId)).toEqual(["ada", "ada-2"]);
	});
});

describe("fake adapter: refresh", () => {
	it("works once; the second use of the same refresh token needs a reconnect", async () => {
		const cred = fakeCred();
		const first = await fakeAdapter.refresh?.(fakeCtx(), cred);
		if (!first) throw new Error("refresh did not return");
		expect(first.secret.refreshToken).not.toBe(cred.secret.refreshToken);
		await expect(fakeAdapter.refresh?.(fakeCtx(), cred)).rejects.toBeInstanceOf(
			ReconnectNeededError,
		);
		await expect(
			fakeAdapter.refresh?.(fakeCtx(), { ...cred, secret: first.secret }),
		).resolves.toBeDefined();
	});

	it("lets exactly one of two refreshes with the same token win", async () => {
		const cred = fakeCred();
		const results = await Promise.allSettled([
			fakeAdapter.refresh?.(fakeCtx(), cred),
			fakeAdapter.refresh?.(fakeCtx(), cred),
		]);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
	});

	it("issues a new access token valid for one hour", async () => {
		const now = new Date("2026-12-08T10:00:00Z");
		const refreshed = await fakeAdapter.refresh?.(
			fakeCtx({ now: () => now }),
			fakeCred(),
		);
		expect(refreshed?.accessExpiresAt).toEqual(
			new Date("2026-12-08T11:00:00Z"),
		);
	});

	it("refuses a refresh token that is not a Fake token", async () => {
		const cred = fakeCred();
		cred.secret.refreshToken = "other-rt";
		await expect(fakeAdapter.refresh?.(fakeCtx(), cred)).rejects.toBeInstanceOf(
			ReconnectNeededError,
		);
	});

	it.each([
		["reconnect", ReconnectNeededError],
		["retryable", RetryableError],
		["permanent", PermanentError],
		["unknown_outcome", UnknownOutcomeError],
	] as const)(
		"a %s fault fails the next refresh as set, once",
		async (fault, type) => {
			const cred = fakeCred();
			await setFault("refresh", fault);
			await expect(
				fakeAdapter.refresh?.(fakeCtx(), cred),
			).rejects.toBeInstanceOf(type);
			await expect(
				fakeAdapter.refresh?.(fakeCtx(), cred),
			).resolves.toBeDefined();
		},
	);

	it("does not use up the refresh token when a fault fails the call", async () => {
		const cred = fakeCred();
		await setFault("refresh", "retryable");
		await expect(fakeAdapter.refresh?.(fakeCtx(), cred)).rejects.toBeInstanceOf(
			RetryableError,
		);
		await expect(fakeAdapter.refresh?.(fakeCtx(), cred)).resolves.toBeDefined();
	});

	it("a retryable fault carries retryAfterSeconds", async () => {
		await setFault("refresh", "retryable");
		const error = await fakeAdapter
			.refresh?.(fakeCtx(), fakeCred())
			.catch((e) => e);
		expect((error as RetryableError).retryAfterSeconds).toBe(1);
	});
});

describe("fake adapter: other calls and the fault switch", () => {
	it("an expired access token is rejected until a refresh", async () => {
		const cred = fakeCred();
		await setFakeFaults(devEnv, { expireAccess: cred.credentialId });
		await expect(
			fakeAdapter.listAccounts(fakeCtx(), cred, "fake"),
		).rejects.toBeInstanceOf(ReconnectNeededError);
		await fakeAdapter.refresh?.(fakeCtx(), cred);
		await expect(
			fakeAdapter.listAccounts(fakeCtx(), cred, "fake"),
		).resolves.toHaveLength(2);
	});

	it("rejects an access token past its expiry time", async () => {
		const cred = fakeCred({ accessExpiresAt: new Date(Date.now() - 1000) });
		await expect(
			fakeAdapter.listAccounts(fakeCtx(), cred, "fake"),
		).rejects.toBeInstanceOf(ReconnectNeededError);
	});

	it("publish gives the same post for the same idempotency key", async () => {
		const cred = fakeCred();
		const input = fakePublishInput("key-1");
		const a = await fakeAdapter.publish(fakeCtx(), input, cred);
		const b = await fakeAdapter.publish(fakeCtx(), input, cred);
		expect(a.externalPostId).toBe("fake-post-key-1");
		expect(b).toEqual(a);
	});

	it.each([
		[
			"publish",
			(c: ReturnType<typeof fakeCred>) =>
				fakeAdapter.publish(fakeCtx(), fakePublishInput(), c),
		],
		[
			"revoke",
			(c: ReturnType<typeof fakeCred>) => fakeAdapter.revoke?.(fakeCtx(), c),
		],
		[
			"metrics",
			(c: ReturnType<typeof fakeCred>) =>
				fakeAdapter.fetchAccountMetrics?.(fakeCtx(), c, fakeChannel),
		],
	] as const)(
		"a fault on %s applies to the next %s only",
		async (call, run) => {
			const cred = fakeCred();
			await setFault(call, "permanent");
			await expect(run(cred)).rejects.toBeInstanceOf(PermanentError);
			await expect(run(cred)).resolves.not.toThrow();
		},
	);

	it("faults on one call type do not touch another", async () => {
		await setFault("revoke", "permanent");
		await expect(
			fakeAdapter.publish(fakeCtx(), fakePublishInput(), fakeCred()),
		).resolves.toBeDefined();
		await expect(
			fakeAdapter.revoke?.(fakeCtx(), fakeCred()),
		).rejects.toBeInstanceOf(PermanentError);
	});

	it("setting ok clears a fault", async () => {
		await setFault("publish", "permanent");
		await setFault("publish", "ok");
		await expect(
			fakeAdapter.publish(fakeCtx(), fakePublishInput(), fakeCred()),
		).resolves.toBeDefined();
	});

	it("records every call for the credential, with outcomes and no token", async () => {
		const cred = fakeCred();
		await fakeAdapter.listAccounts(fakeCtx(), cred, "fake");
		await setFault("publish", "unknown_outcome");
		await fakeAdapter
			.publish(fakeCtx(), fakePublishInput("k"), cred)
			.catch((error) => expect(isTypedError(error)).toBe(true));
		await fakeAdapter.publish(fakeCtx(), fakePublishInput("k"), cred);
		await fakeAdapter.revoke?.(fakeCtx(), cred);
		const calls = await listFakeCalls(devEnv, cred.credentialId);
		expect(calls.map((c) => [c.call, c.outcome])).toEqual([
			["listAccounts", "ok"],
			["publish", "unknown_outcome"],
			["publish", "ok"],
			["revoke", "ok"],
		]);
		expect(calls[2]?.externalPostId).toBe("fake-post-k");
		expect(JSON.stringify(calls)).not.toContain(cred.secret.refreshToken);
		expect(JSON.stringify(calls)).not.toContain(cred.secret.accessToken);
	});

	it("records a reused refresh token", async () => {
		const cred = fakeCred();
		await fakeAdapter.refresh?.(fakeCtx(), cred);
		await fakeAdapter.refresh?.(fakeCtx(), cred).catch(() => undefined);
		const calls = await listFakeCalls(devEnv, cred.credentialId);
		expect(calls.map((c) => c.outcome)).toEqual(["ok", "used_refresh_token"]);
	});

	it("returns post metrics for each id", async () => {
		const metrics = await fakeAdapter.fetchPostMetrics?.(
			fakeCtx(),
			fakeCred(),
			fakeChannel,
			["a", "b"],
		);
		expect(metrics?.map((m) => m.externalPostId)).toEqual(["a", "b"]);
	});
});

describe("fake adapter: rules and options", () => {
	it("describes MP4, 1 to 600 seconds and up to 1 GB", () => {
		const rules = fakeAdapter.videoRules("fake");
		expect(rules.containers).toEqual(["mp4"]);
		expect(rules.minDurationSeconds).toBe(1);
		expect(rules.maxDurationSeconds).toBe(600);
		expect(rules.maxFileSizeBytes).toBe(1_073_741_824);
	});

	it("describes one Visibility select with Public and Private", async () => {
		const fields = await fakeAdapter.describePostOptions(
			fakeCtx(),
			fakeChannel,
			fakeCred(),
		);
		expect(fields).toHaveLength(1);
		expect(fields[0]).toMatchObject({
			type: "select",
			label: "Visibility",
			choices: [
				{ value: "public", label: "Public" },
				{ value: "private", label: "Private" },
			],
		});
	});

	it("is configured only with DEV_ROUTES=1", () => {
		expect(fakeAdapter.isConfigured(devEnv)).toBe(true);
		expect(fakeAdapter.isConfigured({ ...devEnv, DEV_ROUTES: "0" })).toBe(
			false,
		);
	});

	it("faults and calls refuse to work without DEV_ROUTES=1", async () => {
		const off = { ...devEnv, DEV_ROUTES: undefined } as unknown as Env;
		await expect(setFakeFaults(off, { refresh: "ok" })).rejects.toBeInstanceOf(
			FakePlatformDisabledError,
		);
		await expect(listFakeCalls(off)).rejects.toBeInstanceOf(
			FakePlatformDisabledError,
		);
	});
});
