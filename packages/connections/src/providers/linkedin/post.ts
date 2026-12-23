import { z } from "zod";
import type { PublishCtx, PublishResult } from "../../contract/types";
import {
	PermanentError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import { escapeCommentary } from "./commentary";
import { linkedinFetch, REST_URL, typedErrorOfResponse } from "./http";
import { authorUrn } from "./urn";
import { restHeaders } from "./version";

const PostUrn = z.string().regex(/^urn:li:[A-Za-z]+:[A-Za-z0-9_-]{1,100}$/);

export function postUrl(urn: string): string {
	return `https://www.linkedin.com/feed/update/${urn}/`;
}

/**
 * The one call that creates: the request may have reached LinkedIn when no answer came back, so a failure to
 * get an answer is `UnknownOutcomeError` and is never sent again.
 */
async function sendCreate(
	ctx: PublishCtx,
	url: string,
	init: RequestInit,
): Promise<Response> {
	try {
		return await linkedinFetch(ctx, url, init);
	} catch (error) {
		if (error instanceof RetryableError) {
			throw new UnknownOutcomeError(
				{
					message:
						"LinkedIn could not be reached, so the outcome is not known.",
				},
				{ cause: error },
			);
		}
		throw error;
	}
}

/**
 * `POST /rest/posts`: the post with the caption as typed, the processed video and the optional title.
 * `201` gives the post URN in `x-restli-id`. A 5xx, a network failure and a `201` with no id are
 * `UnknownOutcomeError`: the post may exist, so the step is never run again. A 429 or a 4xx was refused
 * before any post was made.
 */
export async function createPost(
	ctx: PublishCtx,
	accessToken: string,
	input: { memberId: string; video: string; caption: string; title?: string },
): Promise<PublishResult> {
	const title = input.title?.trim() ? input.title : undefined;
	const response = await sendCreate(ctx, `${REST_URL}/posts`, {
		method: "POST",
		headers: {
			...restHeaders(accessToken),
			"content-type": "application/json",
		},
		body: JSON.stringify({
			author: authorUrn(input.memberId),
			commentary: escapeCommentary(input.caption),
			visibility: "PUBLIC",
			distribution: {
				feedDistribution: "MAIN_FEED",
				targetEntities: [],
				thirdPartyDistributionChannels: [],
			},
			content: {
				media: { id: input.video, ...(title === undefined ? {} : { title }) },
			},
			lifecycleState: "PUBLISHED",
			isReshareDisabledByAuthor: false,
		}),
	});
	await response.body?.cancel();
	if (response.status >= 500) {
		throw new UnknownOutcomeError({
			message: "LinkedIn had a server error, so the outcome is not known.",
		});
	}
	if (response.status !== 201) {
		if (response.ok) {
			throw new UnknownOutcomeError({
				message: "LinkedIn answered without the post being confirmed.",
			});
		}
		throw typedErrorOfResponse(response, { connecting: false, now: ctx.now() });
	}
	const id = PostUrn.safeParse(response.headers.get("x-restli-id"));
	if (!id.success) {
		throw new UnknownOutcomeError({
			message: "LinkedIn made the post but sent no id for it.",
		});
	}
	return { externalPostId: id.data, url: postUrl(id.data) };
}

export function notAPost(): PermanentError {
	return new PermanentError({
		message: "This is not a LinkedIn post id.",
		userMessage: "This is not a LinkedIn post id.",
	});
}
