import { env } from "cloudflare:workers";
import {
	getAdapter,
	listFakeCalls,
	type ProviderAdapter,
} from "@app/connections";
import { getDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import { afterAll, describe, expect, it } from "vitest";
import { fakeChannel, readyVideo } from "../testing/support";
import { checkPost } from "./checks";

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
afterAll(() => users.cleanup());

const fake = getAdapter("fake", env);
const withRules = (
	base: ProviderAdapter,
	rules: Partial<ReturnType<ProviderAdapter["videoRules"]>>,
	extra: Partial<ProviderAdapter> = {},
): ProviderAdapter => ({
	...base,
	videoRules: (platform) => ({ ...base.videoRules(platform), ...rules }),
	...extra,
});

async function setup(options: { publishVia?: "api" | "buffer" } = {}) {
	const alice = await users.create("alice");
	return users.inRequest(async () => {
		const { channel, credentialId } = await fakeChannel(
			alice.workspaceId,
			options,
		);
		const videoId = await readyVideo(alice.workspaceId);
		return { workspaceId: alice.workspaceId, channel, credentialId, videoId };
	});
}

const base = (ctx: Awaited<ReturnType<typeof setup>>) => ({
	env,
	workspaceId: ctx.workspaceId,
	channelId: ctx.channel.id,
	videoId: ctx.videoId,
});

describe("checkPost", () => {
	it("passes a fitting video and caption", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			expect(
				await checkPost({
					...base(ctx),
					caption: "hello",
					options: { visibility: "public" },
				}),
			).toEqual({ ok: true, problems: [] });
		});
	});

	it("says Reconnect for an expired sign-in and makes no vendor call", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await getDb().query(
				"UPDATE provider_credential SET status = 'reconnect_needed', status_reason = 'sign-in expired' WHERE id = $1",
				[ctx.credentialId],
			);
			const result = await checkPost({ ...base(ctx), caption: "hi" });
			expect(result.ok).toBe(false);
			expect(result.problems).toEqual([
				{
					code: "reconnect_needed",
					message: `Reconnect Fake (${ctx.channel.handle}) first.`,
				},
			]);
			expect(await listFakeCalls(env, ctx.credentialId)).toEqual([]);
		});
	});

	it("reports a missing channel and a missing video", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const noChannel = await checkPost({
				...base(ctx),
				channelId: crypto.randomUUID(),
				caption: "hi",
			});
			expect(noChannel.problems.map((p) => p.code)).toEqual([
				"channel_not_found",
			]);
			const noVideo = await checkPost({
				...base(ctx),
				videoId: crypto.randomUUID(),
				caption: "hi",
			});
			expect(noVideo.problems.map((p) => p.code)).toEqual(["video_not_found"]);
		});
	});

	it("refuses a video that is still uploading", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			await getDb().query(
				"UPDATE video SET status = 'uploading' WHERE id = $1",
				[ctx.videoId],
			);
			const result = await checkPost({ ...base(ctx), caption: "hi" });
			expect(result.problems.map((p) => p.code)).toEqual(["video_not_ready"]);
		});
	});

	it("refuses a video of another profile than the channel's", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const profile = await getDb().query(
				"INSERT INTO profile (workspace_id, name, color) VALUES ($1, 'Other', 'blue') RETURNING id",
				[ctx.workspaceId],
			);
			await getDb().query("UPDATE video SET profile_id = $1 WHERE id = $2", [
				profile.rows[0]?.id,
				ctx.videoId,
			]);
			const result = await checkPost({ ...base(ctx), caption: "hi" });
			expect(result.problems.map((p) => p.code)).toEqual([
				"video_wrong_profile",
			]);
		});
	});

	it("applies the platform's video rules", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const result = await checkPost({
				...base(ctx),
				caption: "hi",
				adapterOf: () => withRules(fake, { maxDurationSeconds: 2 }),
			});
			expect(result.problems).toEqual([
				expect.objectContaining({ code: "too_long", field: "video" }),
			]);
			expect(result.problems[0]?.message).toContain("Fake");
		});
	});

	it("checks the caption limit on each side, by grapheme", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const adapterOf = () => withRules(fake, { captionMaxLength: 5 });
			const at = await checkPost({
				...base(ctx),
				caption: "👨‍👩‍👧a👍🏽bc",
				adapterOf,
			});
			expect(at.ok).toBe(true);
			const over = await checkPost({
				...base(ctx),
				caption: "👨‍👩‍👧a👍🏽bcd",
				adapterOf,
			});
			expect(over.problems).toEqual([
				{
					code: "caption_too_long",
					message: "Caption too long for Fake (max 5).",
					field: "caption",
				},
			]);
		});
	});

	it("uses the adapter's own caption count when it has one", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const adapterOf = () =>
				withRules(fake, { captionMaxLength: 10 }, { countCaption: () => 11 });
			const result = await checkPost({ ...base(ctx), caption: "a", adapterOf });
			expect(result.problems.map((p) => p.code)).toEqual(["caption_too_long"]);
		});
	});

	it("maps each options issue to a field id", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const result = await checkPost({
				...base(ctx),
				caption: "hi",
				options: { visibility: "secret" },
			});
			expect(result.problems).toEqual([
				{
					code: "option_invalid",
					message: 'The Fake option "visibility" is not valid.',
					field: "visibility",
				},
			]);
			const skipped = await checkPost({ ...base(ctx), caption: "hi" });
			expect(skipped.ok).toBe(true);
		});
	});

	it("uses the buffer adapter for a Buffer channel", async () => {
		const ctx = await setup({ publishVia: "buffer" });
		await users.inRequest(async () => {
			const asked: string[] = [];
			const result = await checkPost({
				...base(ctx),
				caption: "x".repeat(8),
				adapterOf: (provider) => {
					asked.push(provider);
					return withRules(fake, { captionMaxLength: 7 });
				},
			});
			expect(asked).toEqual(["buffer"]);
			expect(result.problems.map((p) => p.code)).toEqual(["caption_too_long"]);
		});
	});

	it("reports an unknown provider as a problem", async () => {
		const ctx = await setup();
		await users.inRequest(async () => {
			const result = await checkPost({
				...base(ctx),
				caption: "hi",
				adapterOf: () => {
					throw new Error("none");
				},
			});
			expect(result.problems.map((p) => p.code)).toEqual([
				"provider_unavailable",
			]);
		});
	});
});
