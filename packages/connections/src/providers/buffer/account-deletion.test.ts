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
import {
	cleanupBufferPosts,
	MAX_RATE_LIMIT_WAIT_SECONDS,
	summarizeBufferPosts,
} from "./account-deletion";
import {
	getBufferPost,
	insertBufferPost,
	setBufferPostStatus,
} from "./buffer-post-store";
import { createFakeBuffer, type FakeBufferOptions } from "./fake-buffer-http";
import { bufferEnv, seedPublishTarget } from "./test-support";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

let logs: Array<Record<string, unknown>> = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		try {
			logs.push(JSON.parse(String(line)) as Record<string, unknown>);
		} catch {
			// not a JSON log line
		}
	});
});
afterEach(() => vi.restoreAllMocks());

const known = ["fake-access-0"];
const deletesOf = (fake: ReturnType<typeof createFakeBuffer>) =>
	fake.calls.filter((call) => call.operation === "DeletePost");

async function seed(statuses: Array<"pending" | "sent" | "no-credential">) {
	const target = await users.inRequest(() => seedPublishTarget(users, "x"));
	const ids: string[] = [];
	await users.inRequest(async () => {
		for (const [index, kind] of statuses.entries()) {
			const bufferPostId = `bp-${crypto.randomUUID()}-${index}`;
			ids.push(bufferPostId);
			if (kind === "no-credential") {
				await getDb().query(
					"INSERT INTO buffer_post (workspace_id, channel_id, credential_id, buffer_post_id) VALUES ($1, $2, NULL, $3)",
					[target.workspaceId, target.channel.id, bufferPostId],
				);
				continue;
			}
			await insertBufferPost({
				workspaceId: target.workspaceId,
				channelId: target.channel.id,
				credentialId: target.cred.credentialId,
				bufferPostId,
			});
			if (kind === "sent") {
				await setBufferPostStatus({
					workspaceId: target.workspaceId,
					bufferPostId,
					status: "sent",
				});
			}
		}
	});
	return { workspaceId: target.workspaceId, ids };
}

const statusOf = (workspaceId: string, id: string) =>
	users.inRequest(async () => (await getBufferPost(workspaceId, id))?.status);

const run = (
	workspaceId: string,
	options: FakeBufferOptions,
	deps: Parameters<typeof cleanupBufferPosts>[1] = {},
) => {
	const fake = createFakeBuffer({ knownAccessTokens: known, ...options });
	return {
		fake,
		done: cleanupBufferPosts(workspaceId, {
			env: bufferEnv,
			fetch: fake.fetch,
			...deps,
		}),
	};
};

describe("summarizeBufferPosts", () => {
	it("counts only pending rows that have a credential", async () => {
		const { workspaceId } = await seed(["pending", "sent", "no-credential"]);
		expect(
			await users.inRequest(() => summarizeBufferPosts(workspaceId)),
		).toEqual([
			"1 post we sent to Buffer that Buffer has not published yet is deleted from Buffer. If Buffer cannot delete it, delete it in Buffer yourself.",
		]);
	});

	it("uses the plural text for two and gives no line for none", async () => {
		const two = await seed(["pending", "pending"]);
		expect(
			await users.inRequest(() => summarizeBufferPosts(two.workspaceId)),
		).toEqual([
			"2 posts we sent to Buffer that Buffer has not published yet are deleted from Buffer. If Buffer cannot delete one, delete it in Buffer yourself.",
		]);
		const none = await seed(["sent"]);
		expect(
			await users.inRequest(() => summarizeBufferPosts(none.workspaceId)),
		).toEqual([]);
	});
});

describe("cleanupBufferPosts", () => {
	it("deletes the pending post at Buffer, marks it deleted, leaves the others and logs the skipped row", async () => {
		const { workspaceId, ids } = await seed([
			"pending",
			"sent",
			"no-credential",
		]);
		const { fake, done } = run(workspaceId, {});
		await done;
		const deletes = deletesOf(fake);
		expect(deletes).toHaveLength(1);
		expect(deletes[0]?.variables).toEqual({ input: { id: ids[0] } });
		expect(deletes[0]?.authorization).toBe("Bearer fake-access-0");
		expect(await statusOf(workspaceId, String(ids[0]))).toBe("deleted");
		expect(await statusOf(workspaceId, String(ids[1]))).toBe("sent");
		expect(await statusOf(workspaceId, String(ids[2]))).toBe("pending");
		expect(
			logs.some(
				(l) =>
					l.msg === "buffer_post_delete_skipped" &&
					l.reason === "no_credential",
			),
		).toBe(true);
	});

	it("sends no second delete when run twice", async () => {
		const { workspaceId } = await seed(["pending", "pending"]);
		const first = run(workspaceId, {});
		await first.done;
		expect(deletesOf(first.fake)).toHaveLength(2);
		const second = run(workspaceId, {});
		await second.done;
		expect(deletesOf(second.fake)).toHaveLength(0);
	});

	it("does nothing and makes no call when no row is pending", async () => {
		const { workspaceId } = await seed(["sent"]);
		const { fake, done } = run(workspaceId, {});
		await done;
		expect(fake.calls).toHaveLength(0);
	});

	it("logs a Buffer error, keeps the row pending and does not throw", async () => {
		const { workspaceId, ids } = await seed(["pending"]);
		const { done } = run(workspaceId, {
			deleteError: { typename: "InvalidInputError", message: "cannot delete" },
		});
		await expect(done).resolves.toBeUndefined();
		expect(await statusOf(workspaceId, String(ids[0]))).toBe("pending");
		expect(
			logs.some(
				(l) =>
					l.msg === "buffer_post_delete_failed" &&
					l.reason === "PermanentError",
			),
		).toBe(true);
	});

	it("marks the row deleted when Buffer says the post is already gone", async () => {
		const { workspaceId, ids } = await seed(["pending"]);
		await run(workspaceId, {
			deleteError: { typename: "NotFoundError", message: "no post" },
		}).done;
		expect(await statusOf(workspaceId, String(ids[0]))).toBe("deleted");
	});

	it("logs a timeout, keeps the row pending and tries the next row", async () => {
		const { workspaceId, ids } = await seed(["pending", "pending"]);
		const fake = createFakeBuffer({ knownAccessTokens: known });
		let calls = 0;
		const hanging = ((input: RequestInfo | URL, init?: RequestInit) => {
			calls += 1;
			if (calls > 1) return fake.fetch(input, init);
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () =>
					reject(new DOMException("aborted", "AbortError")),
				);
			});
		}) as typeof fetch;
		await cleanupBufferPosts(workspaceId, {
			env: bufferEnv,
			fetch: hanging,
			deleteTimeoutMs: 20,
		});
		expect(await statusOf(workspaceId, String(ids[0]))).toBe("pending");
		expect(await statusOf(workspaceId, String(ids[1]))).toBe("deleted");
		expect(
			logs.some(
				(l) => l.msg === "buffer_post_delete_failed" && l.reason === "timeout",
			),
		).toBe(true);
	});

	it("waits out a short Retry-After once and then deletes", async () => {
		const { workspaceId, ids } = await seed(["pending"]);
		const fake = createFakeBuffer({ knownAccessTokens: known });
		let calls = 0;
		const limited = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls += 1;
			if (calls === 1) {
				return new Response("{}", {
					status: 429,
					headers: { "retry-after": "7" },
				});
			}
			return fake.fetch(input, init);
		}) as typeof fetch;
		const waits: number[] = [];
		await cleanupBufferPosts(workspaceId, {
			env: bufferEnv,
			fetch: limited,
			sleep: async (seconds) => {
				waits.push(seconds);
			},
		});
		expect(waits).toEqual([7]);
		expect(await statusOf(workspaceId, String(ids[0]))).toBe("deleted");
	});

	it("stops the credential's rows on a long Retry-After and keeps them pending", async () => {
		const { workspaceId, ids } = await seed(["pending", "pending"]);
		let calls = 0;
		const limited = (async () => {
			calls += 1;
			return new Response("{}", {
				status: 429,
				headers: { "retry-after": String(MAX_RATE_LIMIT_WAIT_SECONDS + 1) },
			});
		}) as unknown as typeof fetch;
		const waits: number[] = [];
		await expect(
			cleanupBufferPosts(workspaceId, {
				env: bufferEnv,
				fetch: limited,
				sleep: async (seconds) => {
					waits.push(seconds);
				},
			}),
		).resolves.toBeUndefined();
		expect(calls).toBe(1);
		expect(waits).toEqual([]);
		expect(await statusOf(workspaceId, String(ids[0]))).toBe("pending");
		expect(await statusOf(workspaceId, String(ids[1]))).toBe("pending");
	});

	it("logs a rejected sign-in, stops after one call and does not throw", async () => {
		const { workspaceId, ids } = await seed(["pending", "pending"]);
		const { fake, done } = run(workspaceId, {
			knownAccessTokens: ["someone-else"],
		});
		await expect(done).resolves.toBeUndefined();
		expect(deletesOf(fake)).toHaveLength(1);
		expect(await statusOf(workspaceId, String(ids[0]))).toBe("pending");
		expect(
			logs.some(
				(l) =>
					l.msg === "buffer_post_delete_failed" &&
					l.reason === "ReconnectNeededError",
			),
		).toBe(true);
	});
});

it("logs a credential it cannot read and goes on without throwing", async () => {
	const { workspaceId, ids } = await seed(["pending"]);
	await users.inRequest(async () => {
		await getDb().query(
			"UPDATE provider_credential SET secret = decode('00', 'hex') WHERE workspace_id = $1",
			[workspaceId],
		);
	});
	const { fake, done } = run(workspaceId, {});
	await expect(done).resolves.toBeUndefined();
	expect(fake.calls).toHaveLength(0);
	expect(await statusOf(workspaceId, String(ids[0]))).toBe("pending");
});
