import { env } from "cloudflare:workers";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { z } from "zod";
import { createKeyRing } from "../crypto/key-ring";
import {
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../errors";
import { fakeAdapter } from "../providers/fake/adapter";
import { listFakeCalls } from "../providers/fake/calls";
import { setFault } from "../providers/fake/test-support";
import { createChannel } from "../stores/channel-store";
import {
	markReconnectNeeded,
	upsertCredential,
} from "../stores/credential-store";
import { ChannelNotFoundError } from "../stores/errors";
import type { StatusReason } from "./status-reasons";
import { withChannelCredential } from "./with-channel-credential";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const devEnv: Env = { ...env, DEV_ROUTES: "1" };
const MINUTE = 60_000;

async function setup(accessExpiresInMs: number) {
	const keyRing = await createKeyRing({ current: env.TOKEN_ENCRYPTION_KEY });
	const alice = await users.create("alice");
	const handle = `h${crypto.randomUUID().slice(0, 8)}`;
	const ids = await users.inRequest(async () => {
		const profile = await getDb().query(
			"SELECT id FROM profile WHERE workspace_id = $1",
			[alice.workspaceId],
		);
		const stored = await upsertCredential({
			keyRing,
			workspaceId: alice.workspaceId,
			provider: "fake",
			credential: {
				externalAccountId: handle,
				secret: {
					accessToken: "fake-at-original",
					refreshToken: `fake-rt-${crypto.randomUUID()}`,
					handle,
					accountCount: 1,
				},
				accessExpiresAt: new Date(Date.now() + accessExpiresInMs),
				refreshExpiresAt: null,
				scopes: ["fake.read"],
			},
		});
		const channel = await createChannel(alice.workspaceId, {
			profileId: z.string().parse(profile.rows[0]?.id),
			platform: "fake",
			externalAccountId: handle,
			handle: `@${handle}`,
			displayName: handle,
			publishVia: "api",
			credentialId: stored.id,
			vendorChannelId: `fake-channel-${handle}`,
		});
		return { credentialId: stored.id, channelId: channel.id };
	});
	return { keyRing, workspaceId: alice.workspaceId, ...ids };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const use = <T>(
	s: Setup,
	fn: Parameters<typeof withChannelCredential<T>>[3],
	extra: Partial<Parameters<typeof withChannelCredential>[0]> = {},
) =>
	withChannelCredential(
		{ env: devEnv, keyRing: s.keyRing, ...extra },
		s.channelId,
		s.workspaceId,
		fn,
	);

const row = (s: Setup) =>
	users.inRequest(async () => {
		const r = await getDb().query<{
			version: number;
			status: string;
			status_reason: string | null;
			last_used_at: Date | null;
			last_refreshed_at: Date | null;
		}>(
			`SELECT version, status, status_reason, last_used_at, last_refreshed_at
			FROM provider_credential WHERE id = $1`,
			[s.credentialId],
		);
		const found = r.rows[0];
		if (!found) throw new Error("no row");
		return found;
	});

const calls = (s: Setup) => listFakeCalls(devEnv, s.credentialId);
const refreshCalls = async (s: Setup) =>
	(await calls(s)).filter((c) => c.call === "refresh");

let logs: string[];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => vi.restoreAllMocks());

describe("withChannelCredential", () => {
	it("passes a fresh credential through without a refresh and sets last_used_at", async () => {
		const s = await setup(60 * MINUTE);
		await users.inRequest(async () => {
			const seen = await use(s, async (_a, cred, channel) => {
				expect(cred.credentialId).toBe(s.credentialId);
				expect(channel.id).toBe(s.channelId);
				return "done";
			});
			expect(seen).toBe("done");
		});
		const after = await row(s);
		expect(after.version).toBe(1);
		expect(after.last_used_at).not.toBeNull();
		expect(await refreshCalls(s)).toHaveLength(0);
	});

	it("does not set last_used_at when the callback fails with another error", async () => {
		const s = await setup(60 * MINUTE);
		await users.inRequest(() =>
			expect(
				use(s, async () => {
					throw new RetryableError({ message: "busy" });
				}),
			).rejects.toBeInstanceOf(RetryableError),
		);
		const after = await row(s);
		expect(after.last_used_at).toBeNull();
		expect(after.status).toBe("active");
	});

	it("refuses a channel of another workspace", async () => {
		const s = await setup(60 * MINUTE);
		const bob = await users.create("bob");
		await users.inRequest(() =>
			expect(
				withChannelCredential(
					{ env: devEnv, keyRing: s.keyRing },
					s.channelId,
					bob.workspaceId,
					async () => "x",
				),
			).rejects.toBeInstanceOf(ChannelNotFoundError),
		);
		expect(await calls(s)).toHaveLength(0);
	});

	it("refreshes a token that expires within 5 minutes and bumps the version", async () => {
		const s = await setup(4 * MINUTE);
		let token = "";
		await users.inRequest(async () => {
			await use(s, async (_a, cred) => {
				token = (cred.secret as { accessToken: string }).accessToken;
				expect(cred.accessExpiresAt?.getTime()).toBeGreaterThan(
					Date.now() + 30 * MINUTE,
				);
			});
		});
		expect(token).not.toBe("fake-at-original");
		const after = await row(s);
		expect(after.version).toBe(2);
		expect(after.last_refreshed_at).not.toBeNull();
		expect(await refreshCalls(s)).toHaveLength(1);
		await users.inRequest(async () => {
			await use(s, async () => undefined);
		});
		expect(await refreshCalls(s)).toHaveLength(1);
	});

	it("does not refresh a token that expires in more than 5 minutes", async () => {
		const s = await setup(6 * MINUTE);
		await users.inRequest(async () => {
			await use(s, async () => undefined);
		});
		expect(await refreshCalls(s)).toHaveLength(0);
	});

	it("minValidityMs widens the window: a token 8 minutes from its end refreshes at 10, and not at the default 5", async () => {
		const s = await setup(8 * MINUTE);
		await users.inRequest(async () => {
			await use(s, async () => undefined);
		});
		expect(await refreshCalls(s)).toHaveLength(0);
		let token = "";
		await users.inRequest(async () => {
			await withChannelCredential(
				{ env: devEnv, keyRing: s.keyRing },
				s.channelId,
				s.workspaceId,
				async (_a, cred) => {
					token = (cred.secret as { accessToken: string }).accessToken;
				},
				{ minValidityMs: 10 * MINUTE },
			);
		});
		expect(token).not.toBe("fake-at-original");
		expect(await refreshCalls(s)).toHaveLength(1);
	});

	it("one refresh for two callers that both ask for 10 minutes", async () => {
		const s = await setup(8 * MINUTE);
		const caller = () =>
			users.inRequest(() =>
				withChannelCredential(
					{ env: devEnv, keyRing: s.keyRing },
					s.channelId,
					s.workspaceId,
					async () => undefined,
					{ minValidityMs: 10 * MINUTE },
				),
			);
		await Promise.all([caller(), caller()]);
		expect(await refreshCalls(s)).toHaveLength(1);
	});

	it("a minValidityMs that is not a positive number means the default 5 minutes", async () => {
		const s = await setup(8 * MINUTE);
		for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY * 0]) {
			await users.inRequest(() =>
				withChannelCredential(
					{ env: devEnv, keyRing: s.keyRing },
					s.channelId,
					s.workspaceId,
					async () => undefined,
					{ minValidityMs: bad },
				),
			);
		}
		expect(await refreshCalls(s)).toHaveLength(0);
	});

	it("refreshes once for two callers in two pools; both get the new token", async () => {
		const s = await setup(-MINUTE);
		const tokens: string[] = [];
		const caller = () =>
			users.inRequest(() =>
				use(s, async (_a, cred) => {
					tokens.push((cred.secret as { accessToken: string }).accessToken);
				}),
			);
		await Promise.all([caller(), caller()]);
		expect(await refreshCalls(s)).toHaveLength(1);
		expect(tokens).toHaveLength(2);
		expect(tokens[0]).toBe(tokens[1]);
		expect(tokens[0]).not.toBe("fake-at-original");
		expect((await row(s)).version).toBe(2);
	});

	it("times out a slow refresh with RetryableError and leaves the row unchanged", async () => {
		const s = await setup(-MINUTE);
		let aborted = false;
		vi.spyOn(fakeAdapter, "refresh").mockImplementation(async (ctx) => {
			await ctx.fetch("https://vendor.invalid/token");
			throw new Error("unreachable");
		});
		const hang = ((_input: unknown, init?: RequestInit) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					aborted = true;
					reject(new Error("aborted"));
				});
			})) as unknown as typeof fetch;
		const before = await row(s);
		await users.inRequest(() =>
			expect(
				use(s, async () => undefined, { fetch: hang, refreshTimeoutMs: 30 }),
			).rejects.toBeInstanceOf(RetryableError),
		);
		expect(aborted).toBe(true);
		const after = await row(s);
		expect(after.version).toBe(before.version);
		expect(after.status).toBe("active");
		expect(after.last_refreshed_at).toBeNull();
	});

	it("keeps the credential active when the vendor fails with another error", async () => {
		const s = await setup(-MINUTE);
		await setFault("refresh", "unknown_outcome");
		await users.inRequest(() =>
			expect(use(s, async () => undefined)).rejects.toBeInstanceOf(
				UnknownOutcomeError,
			),
		);
		expect((await row(s)).status).toBe("active");
	});

	it("marks reconnect_needed when refresh says the sign-in is gone, then fails without a vendor call", async () => {
		const s = await setup(-MINUTE);
		await setFault("refresh", "reconnect");
		await users.inRequest(() =>
			expect(use(s, async () => "x")).rejects.toBeInstanceOf(
				ReconnectNeededError,
			),
		);
		const after = await row(s);
		expect(after.status).toBe("reconnect_needed");
		expect(after.status_reason).toBe("sign-in expired");
		const before = (await calls(s)).length;
		let ran = false;
		await users.inRequest(() =>
			expect(
				use(s, async () => {
					ran = true;
				}),
			).rejects.toBeInstanceOf(ReconnectNeededError),
		);
		expect(ran).toBe(false);
		expect(await calls(s)).toHaveLength(before);
	});

	it("marks reconnect_needed for a provider that cannot refresh", async () => {
		const s = await setup(-MINUTE);
		const capabilities: { refresh: boolean } = fakeAdapter.capabilities;
		const original = capabilities.refresh;
		capabilities.refresh = false;
		try {
			await users.inRequest(() =>
				expect(use(s, async () => "x")).rejects.toBeInstanceOf(
					ReconnectNeededError,
				),
			);
		} finally {
			capabilities.refresh = original;
		}
		const after = await row(s);
		expect(after.status).toBe("reconnect_needed");
		expect(after.status_reason).toBe("sign-in expired");
		expect(await refreshCalls(s)).toHaveLength(0);
	});

	it("marks reconnect_needed when the callback throws ReconnectNeededError, and rethrows it", async () => {
		const s = await setup(60 * MINUTE);
		const failure = new ReconnectNeededError({ message: "vendor said 401" });
		await users.inRequest(() =>
			expect(
				use(s, async () => {
					throw failure;
				}),
			).rejects.toBe(failure),
		);
		const after = await row(s);
		expect(after.status).toBe("reconnect_needed");
		expect(after.status_reason).toBe("access removed");
		expect(after.last_used_at).toBeNull();
	});

	it("only stores status reasons of the closed set", async () => {
		const s = await setup(60 * MINUTE);
		await users.inRequest(async () => {
			await expect(
				markReconnectNeeded(getDb(), {
					workspaceId: s.workspaceId,
					credentialId: s.credentialId,
					reason: "vendor said: token abc" as StatusReason,
				}),
			).rejects.toThrow();
		});
		expect((await row(s)).status).toBe("active");
	});

	it("logs refresh and reconnect events with ids and never a token", async () => {
		const s = await setup(-MINUTE);
		await users.inRequest(async () => {
			await use(s, async () => undefined, { requestId: "req-9" });
		});
		await users.inRequest(() =>
			use(s, async () => {
				throw new ReconnectNeededError({ message: "secret fake-at-leak" });
			}).catch(() => undefined),
		);
		const parsed = logs.map((l) => JSON.parse(l) as Record<string, unknown>);
		const ok = parsed.find((l) => l.msg === "refresh_succeeded");
		expect(ok).toMatchObject({
			provider: "fake",
			credentialId: s.credentialId,
			channelId: s.channelId,
			workspaceId: s.workspaceId,
			requestId: "req-9",
		});
		const marked = parsed.find((l) => l.msg === "credential_reconnect_needed");
		expect(marked).toMatchObject({
			credentialId: s.credentialId,
			reason: "access removed",
		});
		for (const line of logs) {
			expect(line).not.toMatch(/fake-at-|fake-rt-/);
		}
	});
});
