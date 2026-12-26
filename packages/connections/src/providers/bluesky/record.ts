import type { OAuthSession } from "@atproto/oauth-client";
import { PermanentError } from "../../errors";
import type { Facet } from "./facets";
import { REFUSED } from "./service-auth";
import { typedErrorOfResponse } from "./vendor-errors";
import type { BlobRef } from "./video-service";

export const POST_COLLECTION = "app.bsky.feed.post";

export type PostRecordInput = {
	text: string;
	facets: Facet[];
	createdAt: string;
	blob: BlobRef;
	alt: string | undefined;
	width: number;
	height: number;
};

/** The post record: the caption, its link and tag facets, and the video embed. */
export function postRecordOf(input: PostRecordInput) {
	return {
		$type: POST_COLLECTION,
		text: input.text,
		facets: input.facets,
		createdAt: input.createdAt,
		embed: {
			$type: "app.bsky.embed.video",
			video: input.blob,
			...(input.alt ? { alt: input.alt } : {}),
			...(input.width > 0 && input.height > 0
				? { aspectRatio: { width: input.width, height: input.height } }
				: {}),
		},
	};
}

function uriOf(value: unknown): string | undefined {
	const uri = (value as { uri?: unknown } | null)?.uri;
	return typeof uri === "string" && uri.startsWith("at://") ? uri : undefined;
}

async function readUri(response: Response): Promise<string> {
	const uri = uriOf(await response.json().catch(() => undefined));
	if (!uri) {
		throw new PermanentError({
			message: "Bluesky returned an answer we could not read.",
			userMessage: "Bluesky returned an answer we could not read.",
		});
	}
	return uri;
}

/**
 * Creates the post under a fixed `rkey`. A 400 may mean "the record is already there" (an earlier
 * try whose answer was lost), so the record is read back: found means success with its URI, not
 * found means the 400 was a real refusal.
 */
export async function createPostRecord(
	session: OAuthSession,
	input: {
		did: string;
		rkey: string;
		record: ReturnType<typeof postRecordOf>;
		nowMs: number;
	},
): Promise<string> {
	const created = await session.fetchHandler(
		"/xrpc/com.atproto.repo.createRecord",
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				repo: input.did,
				collection: POST_COLLECTION,
				rkey: input.rkey,
				record: input.record,
			}),
		},
	);
	if (created.ok) return readUri(created);
	await created.body?.cancel();
	if (created.status !== 400) {
		throw typedErrorOfResponse(created, input.nowMs, REFUSED);
	}
	const query = new URLSearchParams({
		repo: input.did,
		collection: POST_COLLECTION,
		rkey: input.rkey,
	});
	const existing = await session.fetchHandler(
		`/xrpc/com.atproto.repo.getRecord?${query}`,
	);
	if (existing.ok) return readUri(existing);
	await existing.body?.cancel();
	if (existing.status === 400 || existing.status === 404) {
		throw typedErrorOfResponse(created, input.nowMs, REFUSED);
	}
	throw typedErrorOfResponse(existing, input.nowMs, REFUSED);
}
