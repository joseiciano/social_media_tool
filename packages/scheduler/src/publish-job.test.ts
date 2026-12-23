import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	getAdapter,
	listFakeCalls,
	type ProviderAdapter,
	setFakeFaults,
} from "@app/connections";
import { getDb } from "@app/db";
import { startJob } from "@app/jobs";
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
import { scriptedPublish } from "../../../apps/jobs/test/test-worker";
import { fakeChannel, readyVideo } from "../testing/support";
import { checkPost } from "./checks";
import { claimPost, getPost, insertPost, type PostRecord } from "./post-store";
import { publishPostJobId } from "./publish-job";
import { listPublishedPosts } from "./published-posts";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const workflows = env as unknown as Record<string, Workflow>;
const CAPTION = "a very private caption zq93";

let logs: string[] = [];
beforeEach(() => {
	logs = [];
	vi.spyOn(console, "log").mockImplementation((line: unknown) => {
		logs.push(String(line));
	});
});
afterEach(() => {
	vi.restoreAllMocks();
	scriptedPublish.adapter = null;
});

const parsed = () =>
	logs
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line) as Record<string, unknown>);

async function setup(options: { publishVia?: "api" | "buffer" } = {}) {
	const alice = await users.create("alice");
	return users.inRequest(async () => {
		const { channel, credentialId } = await fakeChannel(
			alice.workspaceId,
			options,
		);
		const videoId = await readyVideo(alice.workspaceId);
		const post = await insertPost({
			workspaceId: alice.workspaceId,
			channelId: channel.id,
			videoId,
			videoName: "clip.mp4",
			caption: CAPTION,
			options: { visibility: "public" },
			scheduledAt: new Date(Date.now() - 1000),
			submissionId: crypto.randomUUID(),
		});
		return { workspaceId: alice.workspaceId, channel, credentialId, post };
	});
}

async function run(
	type: "publish-post" | "scripted-publish",
	post: PostRecord,
	options: { version?: number; sleeps?: boolean } = {},
) {
	const version = options.version ?? post.version;
	const id =
		type === "publish-post"
			? publishPostJobId(post.id, version)
			: `scripted-${post.id}-v${version}`;
	const workflow =
		workflows[
			type === "publish-post"
				? "PUBLISH_POST_WORKFLOW"
				: "SCRIPTED_PUBLISH_WORKFLOW"
		];
	if (!workflow) throw new Error("workflow binding missing");
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		if (!options.sleeps) await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob(
		type,
		{ workspaceId: post.workspaceId, postId: post.id, version },
		{ id, runAt: post.scheduledAt },
	);
	await instance.waitForStatus("complete");
	return instance.getOutput();
}

const rowOf = (workspaceId: string, postId: string) =>
	getPost(workspaceId, postId);
const linksOf = async (owner: string) =>
	(
		await getDb().query(
			"SELECT id FROM video_public_link WHERE owner_key = $1",
			[owner],
		)
	).rows;

describe("publish-post job", () => {
	it("publishes a due post through the Fake adapter", async () => {
		const ctx = await setup();
		expect(await run("publish-post", ctx.post)).toEqual({ ran: true });
		await users.inRequest(async () => {
			const row = await rowOf(ctx.workspaceId, ctx.post.id);
			expect(row).toMatchObject({
				status: "published",
				attempts: 1,
				externalPostId: `fake-post-${ctx.post.idempotencyKey}`,
				externalUrl: `https://fake.invalid/post/fake-post-${ctx.post.idempotencyKey}`,
			});
			expect(row?.publishedAt).toBeInstanceOf(Date);
			const publishes = (await listFakeCalls(env, ctx.credentialId)).filter(
				(call) => call.call === "publish",
			);
			expect(publishes).toHaveLength(1);
			expect(publishes[0]?.externalPostId).toContain(ctx.post.idempotencyKey);
			expect(publishes[0]?.outcome).toBe("ok");
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
			const listed = await listPublishedPosts({ workspaceId: ctx.workspaceId });
			expect(listed).toMatchObject([
				{ postId: ctx.post.id, caption: CAPTION, publishedVia: "api" },
			]);
		});
	});

	it("records a post sent through a Buffer channel as published via buffer", async () => {
		const ctx = await setup({ publishVia: "buffer" });
		expect(await run("publish-post", ctx.post)).toEqual({ ran: true });
		await users.inRequest(async () => {
			expect(await rowOf(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "published",
			});
			const listed = await listPublishedPosts({ workspaceId: ctx.workspaceId });
			expect(listed).toMatchObject([
				{ postId: ctx.post.id, publishedVia: "buffer" },
			]);
		});
	});

	it("logs ids only, never the caption or a token", async () => {
		const ctx = await setup();
		await run("publish-post", ctx.post);
		const events = parsed().filter((line) => line.postId === ctx.post.id);
		expect(events.map((line) => line.msg)).toEqual(
			expect.arrayContaining([
				"post_claimed",
				"post_published",
				"post_links_released",
			]),
		);
		for (const line of events) {
			expect(line).toMatchObject({
				workspaceId: ctx.workspaceId,
				channelId: ctx.channel.id,
				platform: "fake",
				version: 1,
			});
			expect(typeof line.jobId).toBe("string");
		}
		const all = logs.join("\n");
		expect(all).not.toContain(CAPTION);
		expect(all).not.toContain("fake-at-secret-token");
		expect(all).not.toContain("fake-rt-");
	});

	it("ends at isCurrent with no vendor call for a cancelled post", async () => {
		const ctx = await setup();
		await users.inRequest(() =>
			getDb().query("UPDATE post SET status = 'cancelled' WHERE id = $1", [
				ctx.post.id,
			]),
		);
		expect(await run("publish-post", ctx.post)).toEqual({ ran: false });
		await users.inRequest(async () => {
			expect((await rowOf(ctx.workspaceId, ctx.post.id))?.status).toBe(
				"cancelled",
			);
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
	});

	it("ends at isCurrent for another version, and never raises attempts on a second claim", async () => {
		const ctx = await setup();
		expect(await run("publish-post", ctx.post, { version: 2 })).toEqual({
			ran: false,
		});
		await users.inRequest(async () => {
			const row = await rowOf(ctx.workspaceId, ctx.post.id);
			expect(row).toMatchObject({ status: "scheduled", attempts: 0 });
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
			const ids = {
				workspaceId: ctx.workspaceId,
				postId: ctx.post.id,
				version: 1,
			};
			await claimPost(ids);
			await claimPost(ids);
			expect((await rowOf(ctx.workspaceId, ctx.post.id))?.attempts).toBe(1);
		});
	});

	it("releases the links a scripted adapter made, and holds no database scope across a sleep", async () => {
		const ctx = await setup();
		const seen = {
			bodyRuns: 0,
			creates: 0,
			scopeBeforeSteps: [] as boolean[],
			scopeAfterSleep: [] as boolean[],
			linksBeforeFinish: 0,
			steps: [] as string[],
		};
		const scopeOpen = () => {
			try {
				getDb();
				return true;
			} catch {
				return false;
			}
		};
		const base = getAdapter("fake", env);
		const scripted: ProviderAdapter = {
			...base,
			async publish(publishCtx, input) {
				seen.bodyRuns += 1;
				seen.scopeBeforeSteps.push(scopeOpen());
				expect(input.caption).toBe(CAPTION);
				const url = await input.video.publicUrl();
				expect(url).toContain("/files/public/");
				const created = await publishCtx.step("create", async () => {
					seen.creates += 1;
					seen.scopeBeforeSteps.push(scopeOpen());
					return { id: "scripted-1" };
				});
				await publishCtx.sleep("nap", 1);
				seen.scopeAfterSleep.push(scopeOpen());
				seen.linksBeforeFinish = (
					await users.inRequest(() => linksOf(input.idempotencyKey))
				).length;
				await publishCtx.step("confirm", async () => {
					seen.steps.push("confirm");
					return { ok: true };
				});
				return { externalPostId: created.id, url: null };
			},
		};
		scriptedPublish.adapter = scripted;
		expect(await run("scripted-publish", ctx.post, { sleeps: true })).toEqual({
			ran: true,
		});
		expect(seen.creates).toBe(1);
		expect(seen.steps).toEqual(["confirm"]);
		expect(seen.bodyRuns).toBeGreaterThanOrEqual(1);
		expect(seen.scopeBeforeSteps[0]).toBe(false);
		expect(seen.scopeAfterSleep.every((open) => !open)).toBe(true);
		expect(seen.linksBeforeFinish).toBe(1);
		await users.inRequest(async () => {
			const row = await rowOf(ctx.workspaceId, ctx.post.id);
			expect(row).toMatchObject({
				status: "published",
				externalPostId: "scripted-1",
				externalUrl: null,
				attempts: 1,
			});
			expect(await linksOf(ctx.post.idempotencyKey)).toEqual([]);
		});
	});

	it("fails the post with check_failed and makes no publish call when a rule changed since scheduling", async () => {
		const ctx = await setup();
		let publishes = 0;
		const base = getAdapter("fake", env);
		const scripted: ProviderAdapter = {
			...base,
			videoRules: (platform) => ({
				...base.videoRules(platform),
				maxDurationSeconds: 2,
			}),
			async publish() {
				publishes += 1;
				return { externalPostId: "never", url: null };
			},
		};
		scriptedPublish.adapter = scripted;
		await run("scripted-publish", ctx.post);
		expect(publishes).toBe(0);
		await users.inRequest(async () => {
			const row = await rowOf(ctx.workspaceId, ctx.post.id);
			expect(row).toMatchObject({
				status: "failed",
				errorKind: "check_failed",
				attempts: 1,
			});
			const direct = await checkPost({
				env,
				workspaceId: ctx.workspaceId,
				channelId: ctx.channel.id,
				videoId: ctx.post.videoId ?? "",
				caption: CAPTION,
				options: ctx.post.options,
				adapterOf: () => scripted,
			});
			expect(row?.errorMessage).toBe(
				direct.problems.map((problem) => problem.message).join(" "),
			);
			expect(row?.errorMessage).toContain("Fake");
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
		const failed = parsed().filter(
			(line) => line.msg === "post_checked_failed",
		);
		expect(failed).toHaveLength(1);
		expect(failed[0]).toMatchObject({
			workspaceId: ctx.workspaceId,
			postId: ctx.post.id,
			channelId: ctx.channel.id,
			platform: "fake",
			version: 1,
		});
		expect(logs.join("\n")).not.toContain(CAPTION);
	});

	it("fails the post with reconnect_needed when the sign-in expired, with no platform call", async () => {
		const ctx = await setup();
		await users.inRequest(() =>
			getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed', status_reason = 'sign-in expired' WHERE id = $1",
				[ctx.credentialId],
			),
		);
		await run("publish-post", ctx.post);
		await users.inRequest(async () => {
			const row = await rowOf(ctx.workspaceId, ctx.post.id);
			expect(row).toMatchObject({
				status: "failed",
				errorKind: "reconnect_needed",
				errorMessage: `Reconnect Fake (${ctx.channel.handle}) first.`,
			});
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
	});
});

describe("a fresh credential between vendor steps", () => {
	const tokenOf = (cred: { secret: unknown }) =>
		(cred.secret as { accessToken: string }).accessToken;

	const expireStored = (credentialId: string) =>
		users.inRequest(() =>
			getDb().query(
				"UPDATE provider_credential SET access_expires_at = $2 WHERE id = $1",
				[credentialId, new Date(Date.now() + 60_000)],
			),
		);

	const refreshesOf = async (credentialId: string) =>
		(await listFakeCalls(env, credentialId)).filter(
			(call) => call.call === "refresh",
		);

	function scripted(
		onAfterSleep: (
			publishCtx: Parameters<ProviderAdapter["publish"]>[0],
		) => Promise<void>,
	) {
		const base = getAdapter("fake", env);
		const adapter: ProviderAdapter = {
			...base,
			async publish(publishCtx) {
				const created = await publishCtx.step("create", async () => ({
					id: "scripted-1",
				}));
				await publishCtx.sleep("nap", 1);
				await onAfterSleep(publishCtx);
				return { externalPostId: created.id, url: null };
			},
		};
		scriptedPublish.adapter = adapter;
	}

	it("gives the step after a sleep the refreshed token, with one refresh call", async () => {
		const ctx = await setup();
		const seen = { before: "", after: "", viaStep: "" };
		let expired = false;
		const base = getAdapter("fake", env);
		scriptedPublish.adapter = {
			...base,
			async publish(publishCtx, _input, cred) {
				seen.before = tokenOf(cred);
				await publishCtx.step("create", async () => ({ id: "scripted-1" }));
				await publishCtx.sleep("nap", 1);
				if (!expired) {
					expired = true;
					await expireStored(ctx.credentialId);
				}
				const fresh = await publishCtx.freshCredential?.();
				seen.after = fresh ? tokenOf(fresh) : "";
				await publishCtx.step("confirm", async () => {
					const inStep = await publishCtx.freshCredential?.();
					seen.viaStep = inStep ? tokenOf(inStep) : "";
					return { ok: true };
				});
				return { externalPostId: "scripted-1", url: null };
			},
		};
		await run("scripted-publish", ctx.post, { sleeps: true });
		expect(seen.before).toBe("fake-at-secret-token");
		expect(seen.after).not.toBe("");
		expect(seen.after).not.toBe(seen.before);
		expect(seen.viaStep).toBe(seen.after);
		expect(await refreshesOf(ctx.credentialId)).toHaveLength(1);
		await users.inRequest(async () => {
			expect((await rowOf(ctx.workspaceId, ctx.post.id))?.status).toBe(
				"published",
			);
		});
		const all = logs.join("\n");
		expect(all).not.toContain(seen.after);
		expect(all).not.toContain("fake-at-secret-token");
	});

	it("two calls at once make one refresh and both get the same token", async () => {
		const ctx = await setup();
		const tokens: string[] = [];
		let expired = false;
		scripted(async (publishCtx) => {
			if (!expired) {
				expired = true;
				await expireStored(ctx.credentialId);
			}
			const both = await Promise.all([
				publishCtx.freshCredential?.(),
				publishCtx.freshCredential?.(),
			]);
			for (const cred of both) if (cred) tokens.push(tokenOf(cred));
		});
		await run("scripted-publish", ctx.post, { sleeps: true });
		expect(tokens).toHaveLength(2);
		expect(tokens[0]).toBe(tokens[1]);
		expect(tokens[0]).not.toBe("fake-at-secret-token");
		expect(await refreshesOf(ctx.credentialId)).toHaveLength(1);
	});

	it("a token 8 minutes from its end is refreshed when the step asks for 10 minutes, and not at the default", async () => {
		const ctx = await setup();
		let expired = false;
		const tokens: string[] = [];
		scripted(async (publishCtx) => {
			if (!expired) {
				expired = true;
				await users.inRequest(() =>
					getDb().query(
						"UPDATE provider_credential SET access_expires_at = $2 WHERE id = $1",
						[ctx.credentialId, new Date(Date.now() + 8 * 60_000)],
					),
				);
			}
			const plain = await publishCtx.freshCredential?.();
			const wide = await publishCtx.freshCredential?.({
				minValidityMs: 10 * 60_000,
			});
			for (const cred of [plain, wide]) if (cred) tokens.push(tokenOf(cred));
		});
		await run("scripted-publish", ctx.post, { sleeps: true });
		expect(tokens[0]).toBe("fake-at-secret-token");
		expect(tokens[1]).not.toBe("fake-at-secret-token");
		expect(await refreshesOf(ctx.credentialId)).toHaveLength(1);
	});

	it("a sign-in revoked during the publish ends the post as reconnect_needed and marks the credential", async () => {
		const ctx = await setup();
		let expired = false;
		let confirmed = 0;
		scripted(async (publishCtx) => {
			if (!expired) {
				expired = true;
				await expireStored(ctx.credentialId);
				await setFakeFaults(env, { refresh: "reconnect" });
			}
			await publishCtx.freshCredential?.();
			await publishCtx.step("confirm", async () => {
				confirmed += 1;
				return { ok: true };
			});
		});
		await run("scripted-publish", ctx.post, { sleeps: true });
		expect(confirmed).toBe(0);
		await users.inRequest(async () => {
			expect(await rowOf(ctx.workspaceId, ctx.post.id)).toMatchObject({
				status: "failed",
				errorKind: "reconnect_needed",
			});
			const status = await getDb().query<{ status: string }>(
				"SELECT status FROM provider_credential WHERE id = $1",
				[ctx.credentialId],
			);
			expect(status.rows[0]?.status).toBe("reconnect_needed");
		});
	});

	it("holds no database scope after the call returns", async () => {
		const ctx = await setup();
		const open: boolean[] = [];
		scripted(async (publishCtx) => {
			await publishCtx.freshCredential?.();
			try {
				getDb();
				open.push(true);
			} catch {
				open.push(false);
			}
		});
		await run("scripted-publish", ctx.post, { sleeps: true });
		expect(open.length).toBeGreaterThan(0);
		expect(open.every((value) => !value)).toBe(true);
	});
});
