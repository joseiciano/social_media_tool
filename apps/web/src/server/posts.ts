import { env } from "cloudflare:workers";
import {
	cancelPost as cancelPostFor,
	checkComposer as checkComposerFor,
	checkPostOptions as checkPostOptionsFor,
	getComposerData as getComposerDataFor,
	getPostDetails,
	getPostOptions as getPostOptionsFor,
	listPosts as listPostsFor,
	MAX_TARGETS,
	reschedulePost as reschedulePostFor,
	retryPost as retryPostFor,
	ScheduleRefusedError,
	schedulePosts as schedulePostsFor,
} from "@app/scheduler";
import { PostOptionFields } from "@app/scheduler/post-options-model";
import { QUEUE_STATUS_FILTERS, QueueSince } from "@app/scheduler/queue-window";
import { listProfiles as listProfilesFor } from "@app/workspace";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { keyRingFor } from "../connect-handlers";
import { ALL_PROFILES } from "../lib/search-schema";
import { withPostActionErrors } from "../post-errors";
import { currentRequestId } from "../request-log";
import { sessionMiddleware } from "../session-fn";

export type { ListPostsResult, QueuePost } from "@app/scheduler";

const ListPostsInput = z.object({
	profile: z.union([z.literal(ALL_PROFILES), z.uuid()]).optional(),
	status: z.enum(QUEUE_STATUS_FILTERS).optional(),
	since: QueueSince.optional(),
});

function parse(data: unknown): z.output<typeof ListPostsInput> {
	const parsed = ListPostsInput.safeParse(data ?? {});
	if (parsed.success) return parsed.data;
	throw Response.json(
		{
			error: {
				code: "INVALID_QUEUE_FILTER",
				message: "This Queue filter is not valid.",
			},
		},
		{ status: 400 },
	);
}

/**
 * The Queue of the session workspace: posts with their account and profile, the counts for the
 * tabs and whether older posts exist. Takes no workspace id: the session decides. A profile id of
 * another workspace matches no post.
 */
export const listPosts = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator(parse)
	.handler(({ context, data }) =>
		listPostsFor({
			workspaceId: context.session.workspaceId,
			profile: data.profile === ALL_PROFILES ? undefined : data.profile,
			status: data.status,
			since: data.since,
		}),
	);

export type { PostDetails } from "@app/scheduler";

const GetPostInput = z.object({ postId: z.uuid() });

/**
 * One post of the session workspace for the details dialog, or null when it does not exist or
 * belongs to another workspace. Takes no workspace id: the session decides.
 */
export const getPost = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = GetPostInput.safeParse(data);
		if (parsed.success) return parsed.data;
		throw Response.json(
			{
				error: {
					code: "INVALID_POST_ID",
					message: "This post id is not valid.",
				},
			},
			{ status: 400 },
		);
	})
	.handler(({ context, data }) =>
		getPostDetails(context.session.workspaceId, data.postId),
	);

function invalid(code: string, message: string): never {
	throw Response.json({ error: { code, message } }, { status: 400 });
}

const ComposerDataInput = z.object({ profile: z.uuid().optional() });

/**
 * What the composer shows: the workspace's profiles, the chosen one (the asked profile when it is the
 * workspace's, else the first) with its ready videos and its accounts. Takes no workspace id: the session decides.
 */
export const getComposerData = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = ComposerDataInput.safeParse(data ?? {});
		if (parsed.success) return parsed.data;
		return invalid("INVALID_COMPOSER", "This profile is not valid.");
	})
	.handler(async ({ context, data }) => {
		const { workspaceId } = context.session;
		const profiles = await listProfilesFor(workspaceId);
		const chosen =
			profiles.find((profile) => profile.id === data.profile) ?? profiles[0];
		const content = chosen
			? await getComposerDataFor({ env, workspaceId, profileId: chosen.id })
			: null;
		return {
			profiles,
			profileId: chosen?.id ?? null,
			videos: content?.videos ?? [],
			accounts: content?.accounts ?? [],
		};
	});

export type {
	ComposerAccount,
	ComposerCheckLine,
	ComposerVideo,
	OptionValues,
	PostOptionsCheck,
	PostOptionsLoad,
} from "@app/scheduler";

const CheckComposerInput = z.object({
	profileId: z.uuid(),
	videoId: z.uuid().nullable(),
	channelIds: z.array(z.uuid()).max(MAX_TARGETS),
	caption: z.string().max(20_000),
});

/** One check line for each chosen account. Takes no workspace id: the session decides. */
export const checkComposer = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = CheckComposerInput.safeParse(data);
		if (parsed.success) return parsed.data;
		return invalid("INVALID_COMPOSER", "These post details are not valid.");
	})
	.handler(({ context, data }) =>
		checkComposerFor(
			{ ...data, workspaceId: context.session.workspaceId },
			{ env },
		),
	);

const OptionValuesInput = z.record(
	z.string().max(100),
	z.union([z.string().max(2000), z.boolean()]),
);

const PostOptionsInput = z.object({ channelId: z.uuid() });

/**
 * The option fields of one chosen account, or why they could not load. The sign-in stays on the server.
 * Takes no workspace id: the session decides.
 */
export const getPostOptions = createServerFn({ method: "GET" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = PostOptionsInput.safeParse(data);
		if (parsed.success) return parsed.data;
		return invalid("INVALID_CHANNEL", "This account is not valid.");
	})
	.handler(async ({ context, data }) =>
		getPostOptionsFor(
			{ workspaceId: context.session.workspaceId, channelId: data.channelId },
			{
				env,
				keyRing: await keyRingFor(env),
				requestId: currentRequestId(),
			},
		),
	);

const CheckPostOptionsInput = z.object({
	channelId: z.uuid(),
	fields: PostOptionFields,
	values: OptionValuesInput,
});

/** The option errors of one account, by field id, and the choices its platform refuses. Makes no platform call. */
export const checkPostOptions = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = CheckPostOptionsInput.safeParse(data);
		if (parsed.success) return parsed.data;
		return invalid("INVALID_OPTIONS", "These options are not valid.");
	})
	.handler(({ context, data }) =>
		checkPostOptionsFor(
			{ ...data, workspaceId: context.session.workspaceId },
			{ env },
		),
	);

const SchedulePostsInput = z.object({
	submissionId: z.uuid(),
	profileId: z.uuid(),
	videoId: z.uuid(),
	targets: z
		.array(z.object({ channelId: z.uuid(), options: OptionValuesInput }))
		.min(1)
		.max(MAX_TARGETS),
	caption: z.string().max(20_000),
	scheduledAt: z.iso.datetime(),
});

const REFUSAL_STATUS: Partial<Record<ScheduleRefusedError["code"], number>> = {
	target_changed: 409,
	checks_failed: 422,
	schedule_failed: 500,
	workspace_deleting: 409,
};

function refusalResponse(error: ScheduleRefusedError): Response {
	const problems = error.failedTargets.flatMap((target) =>
		(target.problems ?? []).map((problem) => problem.message),
	);
	const message =
		error.code === "checks_failed" && problems.length > 0
			? Array.from(new Set(problems)).join(" ")
			: error.message;
	return Response.json(
		{ error: { code: error.code.toUpperCase(), message } },
		{ status: REFUSAL_STATUS[error.code] ?? 400 },
	);
}

/** Schedule one video to the chosen accounts of a profile: one post each. Takes no workspace id: the session decides. */
export const schedulePosts = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = SchedulePostsInput.safeParse(data);
		if (parsed.success) return parsed.data;
		return invalid("INVALID_POST", "These post details are not valid.");
	})
	.handler(async ({ context, data }) => {
		try {
			return await schedulePostsFor(
				{
					workspaceId: context.session.workspaceId,
					submissionId: data.submissionId,
					profileId: data.profileId,
					videoId: data.videoId,
					caption: data.caption,
					scheduledAt: new Date(data.scheduledAt),
					targets: data.targets,
				},
				{ env, requestId: currentRequestId() },
			);
		} catch (error) {
			if (error instanceof ScheduleRefusedError) throw refusalResponse(error);
			throw error;
		}
	});

const PostActionInput = z.object({ postId: z.uuid() });
const ReschedulePostInput = z.object({
	postId: z.uuid(),
	scheduledAt: z.iso.datetime(),
});

/** Cancel a scheduled post of the session workspace so it never goes out. Takes no workspace id: the session decides. */
export const cancelPost = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = PostActionInput.safeParse(data);
		if (parsed.success) return parsed.data;
		return invalid("INVALID_POST_ID", "This post id is not valid.");
	})
	.handler(async ({ context, data }) => {
		await withPostActionErrors(() =>
			cancelPostFor(
				{ workspaceId: context.session.workspaceId, postId: data.postId },
				{ requestId: currentRequestId() },
			),
		);
		return { ok: true as const };
	});

/** Move a scheduled post of the session workspace to another time. Takes no workspace id: the session decides. */
export const reschedulePost = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = ReschedulePostInput.safeParse(data);
		if (parsed.success) return parsed.data;
		return invalid("INVALID_POST", "This post or time is not valid.");
	})
	.handler(async ({ context, data }) => {
		await withPostActionErrors(() =>
			reschedulePostFor(
				{
					workspaceId: context.session.workspaceId,
					postId: data.postId,
					scheduledAt: new Date(data.scheduledAt),
				},
				{ requestId: currentRequestId() },
			),
		);
		return { ok: true as const };
	});

const RetryPostInput = z.object({
	postId: z.uuid(),
	confirmUnknown: z.boolean().optional(),
});

/** Publish a failed post of the session workspace again. Takes no workspace id: the session decides. `confirmUnknown` is sent only after the user confirmed. */
export const retryPost = createServerFn({ method: "POST" })
	.middleware([sessionMiddleware])
	.validator((data: unknown) => {
		const parsed = RetryPostInput.safeParse(data);
		if (parsed.success) return parsed.data;
		return invalid("INVALID_POST_ID", "This post id is not valid.");
	})
	.handler(async ({ context, data }) => {
		await withPostActionErrors(() =>
			retryPostFor(
				{
					workspaceId: context.session.workspaceId,
					postId: data.postId,
					...(data.confirmUnknown === undefined
						? {}
						: { confirmUnknown: data.confirmUnknown }),
				},
				{ env, requestId: currentRequestId() },
			),
		);
		return { ok: true as const };
	});
