import type { PlatformId } from "@app/connections";
import { getDb } from "@app/db";
import { z } from "zod";
import { POST_ERROR_KINDS, POST_STATUSES, type PostStatus } from "./post-store";
import {
	QUEUE_STATUS_FILTERS,
	QUEUE_WINDOW_DAYS,
	QueueSince,
} from "./queue-window";
import { MAX_STUCK_CHECKS, markStuckPosts } from "./stuck";

export const PLATFORM_IDS = [
	"linkedin",
	"x",
	"tiktok",
	"bluesky",
	"youtube",
	"fake",
] as const satisfies readonly PlatformId[];

export const PROFILE_COLORS = [
	"emerald",
	"violet",
	"amber",
	"sky",
	"rose",
] as const;

export const ListPostsInput = z.object({
	workspaceId: z.uuid(),
	/** A profile id, or absent for all profiles. Another workspace's profile matches no row. */
	profile: z.uuid().optional(),
	status: z.enum(QUEUE_STATUS_FILTERS).default("all"),
	since: QueueSince.default(QUEUE_WINDOW_DAYS),
});
export type ListPostsInput = z.input<typeof ListPostsInput>;

export type QueuePost = {
	id: string;
	/** ISO instant; the browser groups it by day and formats it in its own time zone. */
	scheduledAt: string;
	status: PostStatus;
	caption: string;
	videoName: string;
	errorKind: (typeof POST_ERROR_KINDS)[number] | null;
	errorMessage: string | null;
	account: {
		id: string;
		platform: PlatformId;
		handle: string;
		publishVia: "api" | "buffer";
		/** `reconnect_needed` while the account's sign-in does not work. */
		signIn: "active" | "reconnect_needed";
	};
	profile: {
		id: string;
		name: string;
		color: (typeof PROFILE_COLORS)[number];
	};
};

export type QueueCounts = {
	all: number;
	scheduled: number;
	failed: number;
	published: number;
};

export type ListPostsResult = {
	/** How many accounts hold the `scheduled` posts of the workspace and profile. */
	scheduledAccounts: number;
	posts: QueuePost[];
	counts: QueueCounts;
	/** Published or cancelled posts older than the window that the current filter would show. */
	older: number;
	/** True while a post is `publishing` or a scheduled post is due within a minute, whatever the filter: the page then refetches. */
	active: boolean;
	/** Every post of the workspace and profile, in any status and any age. 0 means the empty state. */
	total: number;
};

const Row = z.object({
	id: z.uuid(),
	scheduled_at: z.date(),
	status: z.enum(POST_STATUSES),
	caption: z.string(),
	video_name: z.string(),
	error_kind: z.enum(POST_ERROR_KINDS).nullable(),
	error_message: z.string().nullable(),
	channel_id: z.uuid(),
	platform: z.enum(PLATFORM_IDS),
	handle: z.string(),
	publish_via: z.enum(["api", "buffer"]),
	channel_status: z.enum(["active", "reconnect_needed"]),
	profile_id: z.uuid(),
	profile_name: z.string(),
	profile_color: z.enum(PROFILE_COLORS),
});

const CountRow = z.object({
	status: z.enum(POST_STATUSES),
	in_window: z.coerce.number(),
	total: z.coerce.number(),
	accounts: z.coerce.number(),
	due_soon: z.coerce.number(),
});

const WINDOWED = "('published', 'cancelled')";

const POSTS_SQL = `SELECT p.id, p.scheduled_at, p.status, p.caption, p.video_name, p.error_kind, p.error_message,
		c.id AS channel_id, c.platform, c.handle, c.publish_via, cr.status AS channel_status,
		pr.id AS profile_id, pr.name AS profile_name, pr.color AS profile_color
	FROM post p
	JOIN channel c ON c.id = p.channel_id AND c.workspace_id = p.workspace_id
	JOIN provider_credential cr ON cr.id = c.credential_id AND cr.workspace_id = p.workspace_id
	JOIN profile pr ON pr.id = c.profile_id AND pr.workspace_id = p.workspace_id
	WHERE p.workspace_id = $1
		AND ($2::uuid IS NULL OR c.profile_id = $2)
		AND ($3::text = 'all' OR p.status = $3)
		AND (p.status NOT IN ${WINDOWED} OR p.scheduled_at >= $4)
	ORDER BY p.scheduled_at, p.id`;

const COUNTS_SQL = `SELECT p.status,
		count(*) FILTER (WHERE p.status NOT IN ${WINDOWED} OR p.scheduled_at >= $3) AS in_window,
		count(*) AS total,
		count(DISTINCT p.channel_id) AS accounts,
		count(*) FILTER (WHERE p.status = 'scheduled' AND p.scheduled_at <= $4) AS due_soon
	FROM post p
	JOIN channel c ON c.id = p.channel_id AND c.workspace_id = p.workspace_id
	WHERE p.workspace_id = $1 AND ($2::uuid IS NULL OR c.profile_id = $2)
	GROUP BY p.status`;

async function readPosts(
	input: z.output<typeof ListPostsInput>,
	cutoff: Date,
	soon: Date,
): Promise<{ posts: QueuePost[]; counts: z.infer<typeof CountRow>[] }> {
	const db = getDb();
	const profile = input.profile ?? null;
	const posts = await db.query(POSTS_SQL, [
		input.workspaceId,
		profile,
		input.status,
		cutoff,
	]);
	const counts = await db.query(COUNTS_SQL, [
		input.workspaceId,
		profile,
		cutoff,
		soon,
	]);
	return {
		posts: posts.rows.map((raw): QueuePost => {
			const row = Row.parse(raw);
			return {
				id: row.id,
				scheduledAt: row.scheduled_at.toISOString(),
				status: row.status,
				caption: row.caption,
				videoName: row.video_name,
				errorKind: row.error_kind,
				errorMessage: row.error_message,
				account: {
					id: row.channel_id,
					platform: row.platform,
					handle: row.handle,
					publishVia: row.publish_via,
					signIn: row.channel_status,
				},
				profile: {
					id: row.profile_id,
					name: row.profile_name,
					color: row.profile_color,
				},
			};
		}),
		counts: counts.rows.map((row) => CountRow.parse(row)),
	};
}

/**
 * The Queue of one workspace: every `scheduled`, `publishing` and `failed` post, and the
 * `published` and `cancelled` posts of the last `since` days, ordered by `scheduled_at`. The profile
 * filter is on the account's current profile, so a moved account moves its posts. A `publishing`
 * post whose job ended is marked `failed` first (`markStuckPosts`), so the list never shows a post
 * stuck in `publishing`. The counts come from the same window and ignore the status filter.
 * Needs a DB scope. Takes the workspace id from the session, never from the client.
 */
export async function listPosts(
	rawInput: ListPostsInput,
	now: Date = new Date(),
): Promise<ListPostsResult> {
	const input = ListPostsInput.parse(rawInput);
	const cutoff = new Date(now.getTime() - input.since * 86_400_000);
	const soon = new Date(now.getTime() + 60_000);
	const publishing = await getDb().query<{ id: string }>(
		`SELECT p.id FROM post p
		JOIN channel c ON c.id = p.channel_id AND c.workspace_id = p.workspace_id
		WHERE p.workspace_id = $1 AND ($2::uuid IS NULL OR c.profile_id = $2) AND p.status = 'publishing'
		ORDER BY p.id LIMIT ${MAX_STUCK_CHECKS}`,
		[input.workspaceId, input.profile ?? null],
	);
	if (publishing.rows.length > 0) {
		await markStuckPosts(
			input.workspaceId,
			publishing.rows.map((row) => row.id),
		);
	}
	const read = await readPosts(input, cutoff, soon);
	const counts: QueueCounts = { all: 0, scheduled: 0, failed: 0, published: 0 };
	let older = 0;
	let total = 0;
	let scheduledAccounts = 0;
	let active = false;
	for (const row of read.counts) {
		total += row.total;
		if (row.status === "publishing" && row.total > 0) active = true;
		if (row.due_soon > 0) active = true;
		counts.all += row.in_window;
		if (row.status === "scheduled") {
			counts.scheduled = row.in_window;
			scheduledAccounts = row.accounts;
		}
		if (row.status === "failed") counts.failed = row.in_window;
		if (row.status === "published") counts.published = row.in_window;
		const olderRows = row.total - row.in_window;
		const shown =
			input.status === "all"
				? row.status === "published" || row.status === "cancelled"
				: input.status === "published" && row.status === "published";
		if (shown) older += olderRows;
	}
	return { posts: read.posts, counts, scheduledAccounts, active, older, total };
}
