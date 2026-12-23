import { describe, expect, it } from "vitest";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
} from "../../errors";
import { createFakeTikTok, FAKE_TIKTOK_ACCOUNT_1 } from "./fake-tiktok";
import { describePostOptions, formatDuration } from "./post-options";
import {
	tiktokChannel,
	tiktokCred,
	tiktokCtx,
	tiktokSecret,
} from "./test-support";
import { CREATOR_INFO_URL } from "./tiktok-api";

const PRIVATE_ACCOUNT = {
	privacy_level_options: ["SELF_ONLY", "FOLLOWER_OF_CREATOR"],
	duet_disabled: true,
	max_video_post_duration_sec: 180,
};

function run(
	fake: ReturnType<typeof createFakeTikTok>,
	logs: { event: string; fields?: Record<string, unknown> }[] = [],
) {
	return describePostOptions(
		tiktokCtx({
			fetch: fake.fetch,
			log: (event, fields) =>
				logs.push({ event, ...(fields ? { fields } : {}) }),
		}),
		tiktokChannel,
		tiktokCred(),
	);
}

const fakeFor = (
	creatorInfo?: Record<string, unknown>,
	creatorInfoFailure?: { status: number; code?: string },
) =>
	createFakeTikTok({
		otherTokens: FAKE_TIKTOK_ACCOUNT_1,
		...(creatorInfo ? { creatorInfo } : {}),
		...(creatorInfoFailure ? { creatorInfoFailure } : {}),
	});

describe("describePostOptions", () => {
	it("lists the notices, the privacy choices TikTok gives and the switches of a private account", async () => {
		const fake = fakeFor(PRIVATE_ACCOUNT);
		const fields = await run(fake);
		expect(fields).toEqual([
			{
				type: "notice",
				id: "creator",
				label: "Account",
				text: "Posting to First Creator",
				placement: "section",
			},
			{
				type: "notice",
				id: "maxDuration",
				label: "Length",
				text: "Your TikTok account can post videos up to 3:00.",
				placement: "section",
			},
			{
				type: "select",
				id: "privacy",
				label: "Who can watch this video",
				required: true,
				choices: [
					{ value: "SELF_ONLY", label: "Only me" },
					{ value: "FOLLOWER_OF_CREATOR", label: "Followers" },
				],
			},
			{
				type: "boolean",
				id: "allowComments",
				label: "Allow comments",
				default: false,
			},
			{
				type: "boolean",
				id: "allowDuet",
				label: "Allow Duet",
				default: false,
				disabled: true,
				disabledReason: "Turned off in your TikTok settings.",
			},
			{
				type: "boolean",
				id: "allowStitch",
				label: "Allow Stitch",
				default: false,
			},
		]);
		const privacy = fields.find((field) => field.id === "privacy");
		expect(privacy).not.toHaveProperty("default");
		expect(
			fake.calls.filter((call) => call.url === CREATOR_INFO_URL),
		).toHaveLength(1);
	});

	it("changes with the answer: all four choices, every switch disabled, another length", async () => {
		const fields = await run(
			fakeFor({
				privacy_level_options: [
					"PUBLIC_TO_EVERYONE",
					"MUTUAL_FOLLOW_FRIENDS",
					"FOLLOWER_OF_CREATOR",
					"SELF_ONLY",
				],
				comment_disabled: true,
				duet_disabled: true,
				stitch_disabled: true,
				max_video_post_duration_sec: 3605,
			}),
		);
		const privacy = fields.find((field) => field.id === "privacy");
		expect(privacy).toMatchObject({
			choices: [
				{ value: "PUBLIC_TO_EVERYONE", label: "Everyone" },
				{ value: "MUTUAL_FOLLOW_FRIENDS", label: "Friends" },
				{ value: "FOLLOWER_OF_CREATOR", label: "Followers" },
				{ value: "SELF_ONLY", label: "Only me" },
			],
		});
		for (const id of ["allowComments", "allowDuet", "allowStitch"]) {
			expect(fields.find((field) => field.id === id)).toMatchObject({
				disabled: true,
				disabledReason: "Turned off in your TikTok settings.",
			});
		}
		expect(fields[1]).toMatchObject({
			text: "Your TikTok account can post videos up to 60:05.",
		});
	});

	it("leaves out a privacy value the app does not know and names the account by username when it has no nickname", async () => {
		const fields = await run(
			fakeFor({
				privacy_level_options: ["SELF_ONLY", "SOMETHING_NEW", "SELF_ONLY"],
				creator_nickname: "",
				creator_username: "the_handle",
			}),
		);
		expect(fields[0]).toMatchObject({ text: "Posting to the_handle" });
		expect(fields[2]).toMatchObject({
			choices: [{ value: "SELF_ONLY", label: "Only me" }],
		});
	});

	it.each([
		[
			"spam_risk_user_banned_from_posting",
			"TikTok has restricted posting for this account.",
		],
		[
			"spam_risk_too_many_posts",
			"TikTok's daily post limit for this account is reached. Try again tomorrow.",
		],
		[
			"reached_active_user_cap",
			"TikTok's daily limit of posting users for this app is reached. Try again tomorrow.",
		],
	])("says the fixed sentence for %s", async (code, sentence) => {
		for (const status of [200, 403]) {
			const error = await run(fakeFor(undefined, { status, code })).catch(
				(caught: unknown) => caught,
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect(error).toMatchObject({ userMessage: sentence });
		}
	});

	it("says TikTok offers no way to post when privacy_level_options is empty or missing", async () => {
		for (const creatorInfo of [
			{ privacy_level_options: [] },
			{ privacy_level_options: undefined },
			{ privacy_level_options: ["SOMETHING_NEW"] },
		]) {
			const error = await run(fakeFor(creatorInfo)).catch(
				(caught: unknown) => caught,
			);
			expect(error).toBeInstanceOf(PermanentError);
			expect(error).toMatchObject({
				userMessage:
					"TikTok does not offer any way to post for this account right now.",
			});
		}
	});

	it("says the generic sentence for any other code, logs the code and never shows TikTok's text", async () => {
		const logs: { event: string; fields?: Record<string, unknown> }[] = [];
		const error = await run(
			fakeFor(undefined, { status: 400, code: "some_new_code" }),
			logs,
		).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(PermanentError);
		expect(error).toMatchObject({
			userMessage: "TikTok does not allow this account to post right now.",
		});
		expect(logs).toEqual([
			{
				event: "tiktok_creator_info_refused",
				fields: { status: 400, code: "some_new_code" },
			},
		]);
	});

	it("maps a bad token to reconnect, a server error to retry and a lost connection to retry, with no token in the error", async () => {
		const invalid = await run(
			fakeFor(undefined, { status: 401, code: "access_token_invalid" }),
		).catch((caught: unknown) => caught);
		expect(invalid).toBeInstanceOf(ReconnectNeededError);
		const invalid200 = await run(
			fakeFor(undefined, { status: 200, code: "access_token_invalid" }),
		).catch((caught: unknown) => caught);
		expect(invalid200).toBeInstanceOf(ReconnectNeededError);
		const server = await run(fakeFor(undefined, { status: 503 })).catch(
			(caught: unknown) => caught,
		);
		expect(server).toBeInstanceOf(RetryableError);
		const limited = await run(
			fakeFor(undefined, { status: 429, code: "rate_limit_exceeded" }),
		).catch((caught: unknown) => caught);
		expect(limited).toBeInstanceOf(RetryableError);
		const timeout = await describePostOptions(
			tiktokCtx({
				fetch: (() => {
					throw new TypeError("network timeout");
				}) as unknown as typeof fetch,
			}),
			tiktokChannel,
			tiktokCred(),
		).catch((caught: unknown) => caught);
		expect(timeout).toBeInstanceOf(RetryableError);
		for (const error of [invalid, server, timeout]) {
			expect(JSON.stringify(error)).not.toContain(tiktokSecret().accessToken);
			expect(String((error as Error).message)).not.toContain(
				tiktokSecret().accessToken,
			);
		}
	});

	it("sends the saved access token", async () => {
		const fake = fakeFor(PRIVATE_ACCOUNT);
		await run(fake);
		expect(fake.calls[0]).toMatchObject({
			method: "POST",
			authorization: `Bearer ${tiktokSecret().accessToken}`,
		});
	});
});

describe("formatDuration", () => {
	it.each([
		[180, "3:00"],
		[59, "0:59"],
		[65, "1:05"],
		[600, "10:00"],
		[90.9, "1:30"],
	])("%s seconds is %s", (seconds, text) => {
		expect(formatDuration(seconds)).toBe(text);
	});
});
