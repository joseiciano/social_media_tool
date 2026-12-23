import {
	ChannelNotFoundError,
	getChannel,
	type PlatformId,
} from "@app/connections";
import { getDb } from "@app/db";
import { z } from "zod";
import {
	Audience,
	listPostSamples,
	type PostSampleState,
} from "./sample-store";
import { SAMPLE_KEYS, type SampleKey, sampleKeysOf } from "./sync-plan";

/** The days the account history shows. */
export const CHANNEL_HISTORY_DAYS = 90;

/** A post or channel that is missing, of another workspace or hidden: one error for all three. */
export class HistoryNotFoundError extends Error {
	readonly code = "HISTORY_NOT_FOUND";

	constructor() {
		super("History not found");
		this.name = "HistoryNotFoundError";
	}
}

export const GetPostHistoryInput = z.object({
	workspaceId: z.uuid(),
	postId: z.uuid(),
});
export type GetPostHistoryInput = z.input<typeof GetPostHistoryInput>;

export const GetChannelHistoryInput = z.object({
	workspaceId: z.uuid(),
	channelId: z.uuid(),
});
export type GetChannelHistoryInput = z.input<typeof GetChannelHistoryInput>;

/** One planned reading of a post. A number the platform did not give is null. */
export type PostHistoryReading = {
	sampleKey: SampleKey;
	state: PostSampleState;
	reason: string | null;
	/** ISO time the reading is or was due. */
	dueAt: string;
	/** ISO time the reading was taken; null for a reading that was not taken. */
	capturedAt: string | null;
	views: number | null;
	likes: number | null;
	comments: number | null;
	shares: number | null;
	watchMinutes: number | null;
	averageViewSeconds: number | null;
	averageViewPercent: number | null;
};

/** The readings of a post in key order. `readings` is empty for a post of a Buffer channel. */
export type PostHistory = {
	postId: string;
	channelId: string;
	platform: PlatformId;
	handle: string;
	caption: string;
	/** ISO time. */
	publishedAt: string;
	readings: PostHistoryReading[];
};

const PostRow = z.object({
	channel_id: z.uuid(),
	caption: z.string(),
	published_at: z.date(),
	published_via: z.enum(["api", "buffer"]).nullable(),
});

/**
 * Needs a DB scope. The readings of a published post, one per planned key of its platform, in key
 * order, each with its state, reason, due time, capture time and numbers. The post is found inside
 * the workspace: a missing post, a post of another workspace and a post that is not published all
 * reject with `HistoryNotFoundError`. A post sent through Buffer has no readings.
 */
export async function getPostHistory(
	input: GetPostHistoryInput,
): Promise<PostHistory> {
	const { workspaceId, postId } = GetPostHistoryInput.parse(input);
	const found = await getDb().query(
		"SELECT channel_id, caption, published_at, published_via FROM post WHERE workspace_id = $1 AND id = $2 AND status = 'published'",
		[workspaceId, postId],
	);
	if (!found.rows[0]) throw new HistoryNotFoundError();
	const post = PostRow.parse(found.rows[0]);
	const channel = await getChannel(workspaceId, post.channel_id).catch(
		(error: unknown) => {
			if (error instanceof ChannelNotFoundError) {
				throw new HistoryNotFoundError();
			}
			throw error;
		},
	);
	const viaBuffer = (post.published_via ?? channel.publishVia) === "buffer";
	const keys = sampleKeysOf(channel.platform);
	const rows = viaBuffer ? [] : await listPostSamples(workspaceId, postId);
	const readings = SAMPLE_KEYS.flatMap((key) => {
		const row = rows.find((r) => r.sampleKey === key);
		if (!row || !keys.includes(key)) return [];
		return [
			{
				sampleKey: row.sampleKey,
				state: row.state,
				reason: row.reason,
				dueAt: row.dueAt.toISOString(),
				capturedAt: row.capturedAt?.toISOString() ?? null,
				views: row.views,
				likes: row.likes,
				comments: row.comments,
				shares: row.shares,
				watchMinutes: row.watchMinutes,
				averageViewSeconds: row.averageViewSeconds,
				averageViewPercent: row.averageViewPercent,
			},
		];
	});
	return {
		postId,
		channelId: post.channel_id,
		platform: channel.platform,
		handle: channel.handle,
		caption: post.caption,
		publishedAt: post.published_at.toISOString(),
		readings,
	};
}

/** One day of an account's history. */
export type ChannelHistoryDay = {
	/** `YYYY-MM-DD`, UTC. */
	day: string;
	followers: number | null;
	audience: Audience | null;
};

/** The followers by day of an account, newest first. `days` is empty for a Buffer channel. */
export type ChannelHistory = {
	channelId: string;
	platform: PlatformId;
	handle: string;
	days: ChannelHistoryDay[];
};

const DayRow = z.object({
	day: z.string(),
	followers: z.string().nullable(),
	audience: z.unknown(),
});

/**
 * Needs a DB scope. The account samples of the last 90 days, newest first. A missing channel and a
 * channel of another workspace reject with `HistoryNotFoundError`. A Buffer channel has no days.
 */
export async function getChannelHistory(
	input: GetChannelHistoryInput,
	now: Date = new Date(),
): Promise<ChannelHistory> {
	const { workspaceId, channelId } = GetChannelHistoryInput.parse(input);
	const channel = await getChannel(workspaceId, channelId).catch(
		(error: unknown) => {
			if (error instanceof ChannelNotFoundError) {
				throw new HistoryNotFoundError();
			}
			throw error;
		},
	);
	const base = {
		channelId,
		platform: channel.platform,
		handle: channel.handle,
	};
	if (channel.publishVia === "buffer") return { ...base, days: [] };
	const result = await getDb().query(
		"SELECT to_char(day, 'YYYY-MM-DD') AS day, followers, audience FROM channel_metric_sample WHERE workspace_id = $1 AND channel_id = $2 AND day > ($3::timestamptz AT TIME ZONE 'UTC')::date - $4::integer ORDER BY day DESC",
		[workspaceId, channelId, now, CHANNEL_HISTORY_DAYS],
	);
	return {
		...base,
		days: result.rows.map((raw) => {
			const row = DayRow.parse(raw);
			return {
				day: row.day,
				followers: row.followers === null ? null : Number(row.followers),
				audience:
					row.audience === null || row.audience === undefined
						? null
						: Audience.parse(row.audience),
			};
		}),
	};
}
