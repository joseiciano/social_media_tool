import { z } from "zod";
import type {
	ChannelRef,
	Cred,
	PlatformId,
	PublishCtx,
	PublishInput,
} from "../../contract/types";
import { classifyError, PermanentError } from "../../errors";
import { freshCredentialOf } from "../../publish-ctx";
import {
	BufferId,
	callBuffer,
	secretsOf,
	typedErrorOfMutation,
} from "./buffer-api";
import { insertBufferPost } from "./buffer-post-store";
import { bufferPostOptionsSchema } from "./post-options";
import type { BufferSecret } from "./secret";

/** The access token must stay valid this long when a step sends it. */
export const TOKEN_VALID_FOR_MS = 10 * 60 * 1000;

/**
 * The fallback when `shareNow` does not publish at once (spec Open Question 2): send with `customScheduled` and a due
 * time one minute ahead. Kept off.
 */
export const USE_CUSTOM_SCHEDULE = false;
export const CUSTOM_SCHEDULE_DELAY_MS = 60 * 1000;

/** YouTube category "People & Blogs", sent on every YouTube post (Buffer asks for one, the composer does not). */
export const YOUTUBE_CATEGORY_ID = "22";

/** Composer option ids to the values Buffer's `PostInputMetaData` takes. */
export const YOUTUBE_PRIVACY = {
	public: "public",
	unlisted: "unlisted",
	private: "private",
} as const;

export const CREATE_POST_QUERY = `mutation CreatePost($input: CreatePostInput!) {
  createPost(input: $input) {
    __typename
    ... on PostActionSuccess { post { id status } }
    ... on MutationError { message }
  }
}`;

const CreatePostData = z.object({
	createPost: z.union([
		z.object({
			__typename: z.literal("PostActionSuccess"),
			post: z.object({ id: BufferId, status: z.string() }),
		}),
		z.object({ __typename: z.string(), message: z.string().default("") }),
	]),
});

export type CreatePostInput = {
	channelId: string;
	mode: "shareNow" | "customScheduled";
	schedulingType: "automatic";
	needsApproval: false;
	text: string;
	dueAt?: string;
	assets: Array<{ video: { url: string } }>;
	metadata?: Record<string, unknown>;
};

/** The `metadata` of the post for a platform, from the composer's option ids. Undefined when the platform has none. */
export function metadataOf(
	platform: PlatformId,
	options: unknown,
): Record<string, unknown> | undefined {
	const parsed = bufferPostOptionsSchema(platform).safeParse(options);
	if (!parsed.success) {
		throw new PermanentError({
			message: "The post options are not valid.",
			userMessage:
				parsed.error.issues[0]?.message ?? "The post options are not valid.",
		});
	}
	if (platform === "youtube") {
		const youtube = parsed.data as {
			title: string;
			privacy: keyof typeof YOUTUBE_PRIVACY;
			madeForKids: "yes" | "no";
		};
		return {
			youtube: {
				title: youtube.title,
				privacy: YOUTUBE_PRIVACY[youtube.privacy],
				madeForKids: youtube.madeForKids === "yes",
				categoryId: YOUTUBE_CATEGORY_ID,
			},
		};
	}
	if (platform === "tiktok") {
		const tiktok = parsed.data as { isAiGenerated: boolean };
		return { tiktok: { isAiGenerated: tiktok.isAiGenerated } };
	}
	return undefined;
}

export function buildCreatePostInput(input: {
	channel: ChannelRef;
	caption: string;
	metadata: Record<string, unknown> | undefined;
	url: string;
	now: Date;
	customSchedule?: boolean;
}): CreatePostInput {
	const custom = input.customSchedule ?? USE_CUSTOM_SCHEDULE;
	const { metadata } = input;
	return {
		channelId: input.channel.vendorChannelId,
		mode: custom ? "customScheduled" : "shareNow",
		schedulingType: "automatic",
		needsApproval: false,
		text: input.caption,
		...(custom
			? {
					dueAt: new Date(
						input.now.getTime() + CUSTOM_SCHEDULE_DELAY_MS,
					).toISOString(),
				}
			: {}),
		assets: [{ video: { url: input.url } }],
		...(metadata ? { metadata } : {}),
	};
}

export type CreatedPost = { bufferPostId: string };

/**
 * Step "create": the one call that makes the post at Buffer. A lost answer, a server error and a failed database write
 * after Buffer answered are all `UnknownOutcomeError` (a post may exist), so the step is never repeated.
 */
export async function createPostStep(
	ctx: PublishCtx,
	input: PublishInput,
	cred: Cred<BufferSecret>,
): Promise<CreatedPost> {
	const metadata = metadataOf(input.channel.platform, input.options);
	const fresh = await freshCredentialOf(ctx, cred, {
		minValidityMs: TOKEN_VALID_FOR_MS,
	});
	let url: string;
	try {
		url = await input.video.publicUrl();
	} catch (error) {
		throw classifyError(error, { creates: false });
	}
	const body = buildCreatePostInput({
		channel: input.channel,
		caption: input.caption,
		metadata,
		url,
		now: ctx.now(),
	});
	const data = await callBuffer(
		ctx,
		{
			accessToken: fresh.secret.accessToken,
			query: CREATE_POST_QUERY,
			variables: { input: body },
			operation: "CreatePost",
			creates: true,
		},
		CreatePostData,
	);
	const result = data.createPost;
	if (!("post" in result)) {
		throw typedErrorOfMutation(
			{ typename: result.__typename, message: result.message },
			[...secretsOf(ctx, fresh.secret.accessToken), url],
		);
	}
	const bufferPostId = result.post.id;
	try {
		await insertBufferPost({
			workspaceId: input.channel.workspaceId,
			channelId: input.channel.id,
			credentialId: cred.credentialId,
			bufferPostId,
		});
	} catch (error) {
		throw classifyError(error, { creates: true });
	}
	ctx.log("buffer_post_created", {
		bufferPostId,
		channelId: input.channel.id,
		mode: body.mode,
	});
	return { bufferPostId };
}
