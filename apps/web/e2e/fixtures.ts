import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { getDb, withStepDb } from "@app/db";
import { createProfile } from "@app/workspace";
import { test as base, expect, type Page } from "@playwright/test";

export { expect };

const WINDOW_MS = 60_000;
const MIN_SAFE_MS = 10_000;

function uniqueIp(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(3));
	return `10.${bytes.join(".")}`;
}

/** Every test sends its own `CF-Connecting-IP`, so no test shares an IP rate limit with another. */
export const test = base.extend({
	extraHTTPHeaders: async ({ extraHTTPHeaders }, use) => {
		await use({ ...extraHTTPHeaders, "CF-Connecting-IP": uniqueIp() });
	},
});

/** Miniflare counts in fixed windows that start on each whole minute. Start a burst with 10 s or more left. */
export async function startBurstInFreshWindow(): Promise<void> {
	const left = WINDOW_MS - (Date.now() % WINDOW_MS);
	if (left < MIN_SAFE_MS) {
		await new Promise((resolve) => setTimeout(resolve, left + 100));
	}
}

/** The signed-in shell shows the account email. The sidebar is hidden on phones until the menu opens, so read its text. */
export async function expectSignedInAs(
	page: Page,
	email: string,
): Promise<void> {
	await expect(page.locator("nav[aria-label=Main]")).toBeAttached();
	await expect(page.locator("#sidebar")).toContainText(email);
}

/** Opens the phone menu when the top bar shows it. Does nothing at 768px and wider. */
export async function openSidebar(page: Page): Promise<void> {
	const menu = page.getByRole("button", { name: "Menu", exact: true });
	if (
		(await menu.isVisible()) &&
		(await menu.getAttribute("aria-expanded")) === "false"
	) {
		await menu.click();
	}
}

export async function signOutFromMenu(page: Page): Promise<void> {
	await openSidebar(page);
	await page.getByRole("button", { name: /Account menu/ }).click();
	await page.getByRole("menuitem", { name: "Sign out" }).click();
}

const dbConfig = {
	connectionString:
		process.env.DATABASE_URL ??
		"postgres://postgres:postgres@postgres:5432/app?sslmode=disable",
	wsProxy: process.env.DB_WS_PROXY ?? "localhost:54321/v1",
};

/** Create a profile in the workspace of the user with this email, through the same domain function the createProfile server function calls. */
export async function createProfileFor(
	email: string,
	name: string,
): Promise<{ id: string; name: string; color: string }> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT w.id FROM workspace w JOIN "user" u ON u.id = w.owner_user_id WHERE u.email = $1`,
			[email],
		);
		const workspaceId = result.rows[0]?.id;
		if (typeof workspaceId !== "string") {
			throw new Error(`No workspace for ${email}`);
		}
		return createProfile(workspaceId, { name });
	});
}

/** The ids of the only channel in the workspace of the user with this email: the Fake faults route needs the credential id. */
export async function onlyChannelFor(
	email: string,
): Promise<{ channelId: string; credentialId: string }> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT c.id, c.credential_id
			FROM channel c
			JOIN workspace w ON w.id = c.workspace_id
			JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1`,
			[email],
		);
		const row = result.rows[0];
		if (
			result.rows.length !== 1 ||
			typeof row?.id !== "string" ||
			typeof row?.credential_id !== "string"
		) {
			throw new Error(`Expected one channel for ${email}`);
		}
		return { channelId: row.id, credentialId: row.credential_id };
	});
}

/** Sets when the only sign-in of the user with this email ends for good: `days` from now. */
export async function endSignInInFor(
	email: string,
	days: number,
): Promise<string> {
	const { credentialId } = await onlyChannelFor(email);
	const endsAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
	await withStepDb(dbConfig, async () => {
		await getDb().query(
			"UPDATE provider_credential SET refresh_expires_at = $2 WHERE id = $1",
			[credentialId, endsAt],
		);
	});
	return endsAt.toISOString();
}

/**
 * Add a TikTok and a LinkedIn channel (handles `@tiktok-e2e` and `@linkedin-e2e`) to the first
 * profile of the user with this email. No provider module for them exists yet, so the rows go in
 * directly; the Channels page only reads them. Their secret is a placeholder nothing decrypts.
 */
export async function addUnswitchableChannelsFor(email: string): Promise<void> {
	await withStepDb(dbConfig, async () => {
		const owner = await getDb().query(
			`SELECT w.id AS workspace_id,
				(SELECT p.id FROM profile p WHERE p.workspace_id = w.id ORDER BY p.created_at LIMIT 1) AS profile_id
			FROM workspace w JOIN "user" u ON u.id = w.owner_user_id WHERE u.email = $1`,
			[email],
		);
		const row = owner.rows[0];
		if (typeof row?.workspace_id !== "string") {
			throw new Error(`No workspace for ${email}`);
		}
		for (const platform of ["tiktok", "linkedin"]) {
			const credential = await getDb().query(
				`INSERT INTO provider_credential (id, workspace_id, provider, external_account_id, secret, secret_key_id)
				VALUES (gen_random_uuid(), $1, $2, $3, '\\x00', 'e2e') RETURNING id`,
				[row.workspace_id, platform, `${platform}-e2e`],
			);
			await getDb().query(
				`INSERT INTO channel (id, workspace_id, profile_id, platform, external_account_id, handle,
					display_name, publish_via, credential_id, vendor_channel_id)
				VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $5, 'api', $6, $4)`,
				[
					row.workspace_id,
					row.profile_id,
					platform,
					`${platform}-e2e`,
					`@${platform}-e2e`,
					credential.rows[0]?.id,
				],
			);
		}
	});
}

/** The names and statuses of the videos in the workspace of the user with this email. */
export async function videosFor(
	email: string,
): Promise<{ name: string; status: string }[]> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT v.name, v.status
			FROM video v
			JOIN workspace w ON w.id = v.workspace_id
			JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1
			ORDER BY v.created_at`,
			[email],
		);
		return result.rows.map((row) => ({
			name: String(row.name),
			status: String(row.status),
		}));
	});
}

/**
 * A public link for the first video of the user with this email, made the way `publicUrl()`
 * makes it: a row in `video_public_link` and a URL signed with `MEDIA_LINK_KEY` from `.dev.vars`.
 */
export async function publicLinkFor(
	email: string,
	origin: string,
	owner: string,
): Promise<string> {
	const vars = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
	const key = /^MEDIA_LINK_KEY=(.+)$/m.exec(vars)?.[1];
	if (!key) throw new Error("MEDIA_LINK_KEY is missing in apps/web/.dev.vars");
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`INSERT INTO video_public_link (workspace_id, video_id, owner_key, label, expires_at)
			SELECT v.workspace_id, v.id, $2, 'e2e', now() + interval '1 hour'
			FROM video v
			JOIN workspace w ON w.id = v.workspace_id
			JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1 AND v.status = 'ready'
			ORDER BY v.created_at LIMIT 1
			RETURNING id`,
			[email, owner],
		);
		const id = String(result.rows[0]?.id);
		const mac = createHmac("sha256", Buffer.from(key, "base64"))
			.update(id)
			.digest("base64url");
		return `${origin}/files/public/${id}.${mac}/clip.webm`;
	});
}

export async function deletePublicLinks(owner: string): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query("DELETE FROM video_public_link WHERE owner_key = $1", [
			owner,
		]);
	});
}

/** A link row for the first ready video of the user with this email, ending in an hour. */
export async function addLinkNoteFor(
	email: string,
	owner: string,
	label: string,
): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query(
			`INSERT INTO video_public_link (workspace_id, video_id, owner_key, label, expires_at)
			SELECT v.workspace_id, v.id, $2, $3, now() + interval '1 hour'
			FROM video v
			JOIN workspace w ON w.id = v.workspace_id
			JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1 AND v.status = 'ready'
			ORDER BY v.created_at LIMIT 1`,
			[email, owner, label],
		);
	});
}

/**
 * A channel with a placeholder sign-in (no provider module reads it) in the profile with this name, or the
 * first profile. `reconnect` marks its sign-in `reconnect_needed`. The Queue only reads these rows.
 */
export async function addChannelFor(
	email: string,
	options: {
		platform: "tiktok" | "linkedin" | "x" | "youtube";
		handle: string;
		profile?: string;
		reconnect?: boolean;
		/** A Buffer channel: its credential is a Buffer one. */
		via?: "buffer";
	},
): Promise<string> {
	return withStepDb(dbConfig, async () => {
		const owner = await getDb().query(
			`SELECT w.id AS workspace_id,
				(SELECT p.id FROM profile p WHERE p.workspace_id = w.id
					AND ($2::text IS NULL OR p.name = $2) ORDER BY p.created_at LIMIT 1) AS profile_id
			FROM workspace w JOIN "user" u ON u.id = w.owner_user_id WHERE u.email = $1`,
			[email, options.profile ?? null],
		);
		const row = owner.rows[0];
		if (typeof row?.workspace_id !== "string" || !row.profile_id) {
			throw new Error(`No workspace or profile for ${email}`);
		}
		const credential = await getDb().query(
			`INSERT INTO provider_credential (id, workspace_id, provider, external_account_id, status, secret, secret_key_id)
			VALUES (gen_random_uuid(), $1, $2, $3, $4, '\\x00', 'e2e') RETURNING id`,
			[
				row.workspace_id,
				options.via === "buffer" ? "buffer" : options.platform,
				options.handle,
				options.reconnect ? "reconnect_needed" : "active",
			],
		);
		const channel = await getDb().query(
			`INSERT INTO channel (id, workspace_id, profile_id, platform, external_account_id, handle,
				display_name, publish_via, credential_id, vendor_channel_id)
			VALUES (gen_random_uuid(), $1, $2, $3, $4, $4, $4, $6, $5, $4) RETURNING id`,
			[
				row.workspace_id,
				row.profile_id,
				options.platform,
				options.handle,
				credential.rows[0]?.id,
				options.via === "buffer" ? "buffer" : "api",
			],
		);
		return String(channel.rows[0]?.id);
	});
}

/** Moves the channel with this handle to the profile with this name, as the Channels settings do. */
export async function moveChannelFor(
	email: string,
	handle: string,
	profile: string,
): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query(
			`UPDATE channel c SET profile_id = p.id
			FROM profile p, workspace w, "user" u
			WHERE u.email = $1 AND w.owner_user_id = u.id AND c.workspace_id = w.id
				AND p.workspace_id = w.id AND p.name = $3 AND c.handle = $2`,
			[email, handle, profile],
		);
	});
}

export type PostFixture = {
	handle: string;
	caption: string;
	status: "scheduled" | "publishing" | "published" | "failed" | "cancelled";
	scheduledAt: Date;
	errorMessage?: string;
	/** Stored on a published post only. */
	externalUrl?: string;
	/** A failed post's end kind. Default `permanent`. */
	errorKind?: "permanent" | "unknown_outcome" | "stopped" | "check_failed";
	/** The name of an uploaded video of the workspace; the post points at it. Default: no video row. */
	videoName?: string;
};

/** A post row for the channel with this handle, as `schedulePosts` and the job leave it. Returns the post id. */
export async function addPostFor(
	email: string,
	post: PostFixture,
): Promise<string> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`INSERT INTO post (workspace_id, channel_id, video_id, video_name, caption, scheduled_at, submission_id,
				status, error_kind, error_message, external_post_id, published_at, external_url)
			SELECT c.workspace_id, c.id,
				(SELECT v.id FROM video v WHERE v.workspace_id = c.workspace_id AND v.name = $8),
				COALESCE($8, 'clip.mp4'), $3, $4, gen_random_uuid(), $5,
				CASE WHEN $5 = 'failed' THEN COALESCE($9, 'permanent') END, $6,
				CASE WHEN $5 = 'published' THEN 'e2e-ext' END,
				CASE WHEN $5 = 'published' THEN $4::timestamptz END,
				CASE WHEN $5 = 'published' THEN $7 END
			FROM channel c
			JOIN workspace w ON w.id = c.workspace_id
			JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1 AND c.handle = $2
			RETURNING id`,
			[
				email,
				post.handle,
				post.caption,
				post.scheduledAt,
				post.status,
				post.errorMessage ?? null,
				post.externalUrl ?? null,
				post.videoName ?? null,
				post.errorKind ?? null,
			],
		);
		const id = result.rows[0]?.id;
		if (typeof id !== "string") {
			throw new Error(`No channel ${post.handle} for ${email}`);
		}
		return id;
	});
}

/** Sets the status of a post row, as the publish job's claim does for `publishing`. */
export async function setPostStatusFor(
	postId: string,
	status: "publishing" | "scheduled",
): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query("UPDATE post SET status = $2 WHERE id = $1", [
			postId,
			status,
		]);
	});
}

/** The status, version and time of one post row. */
export async function postRowFor(
	postId: string,
): Promise<{ status: string; version: number; scheduledAt: Date }> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			"SELECT status, version, scheduled_at FROM post WHERE id = $1",
			[postId],
		);
		const row = result.rows[0];
		if (!row) throw new Error(`No post ${postId}`);
		return {
			status: String(row.status),
			version: Number(row.version),
			scheduledAt: new Date(row.scheduled_at),
		};
	});
}

/** What the publish job does at the end: the post is published. */
export async function publishPostFor(postId: string): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query(
			`UPDATE post SET status = 'published', external_post_id = 'e2e-ext', published_at = now(),
				version = version + 1 WHERE id = $1`,
			[postId],
		);
	});
}

/** The stored options of every post of the user with this email, oldest first, with the account handle. */
export async function postOptionsFor(
	email: string,
): Promise<{ handle: string; options: Record<string, unknown> }[]> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT c.handle, p.options
			FROM post p
			JOIN channel c ON c.id = p.channel_id
			JOIN workspace w ON w.id = p.workspace_id
			JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1
			ORDER BY p.created_at, c.handle`,
			[email],
		);
		return result.rows.map((row) => ({
			handle: String(row.handle),
			options: row.options as Record<string, unknown>,
		}));
	});
}

/** The stored caption of every post of the user with this email, oldest first, with the account handle. */
export async function postCaptionsFor(
	email: string,
): Promise<{ handle: string; caption: string }[]> {
	return withStepDb(dbConfig, async () => {
		const result = await getDb().query(
			`SELECT c.handle, p.caption
			FROM post p
			JOIN channel c ON c.id = p.channel_id
			JOIN workspace w ON w.id = p.workspace_id
			JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1
			ORDER BY p.created_at, c.handle`,
			[email],
		);
		return result.rows.map((row) => ({
			handle: String(row.handle),
			caption: String(row.caption),
		}));
	});
}

/** A `done` reading of a published post, as the metrics job writes it. A null count is a number the platform did not give. */
export async function addReadingFor(
	postId: string,
	reading: {
		views: number | null;
		likes: number | null;
		comments: number | null;
	},
	capturedAt: Date = new Date(),
): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query(
			`INSERT INTO post_metric_sample (post_id, sample_key, workspace_id, channel_id, external_post_id,
				published_at, due_at, state, attempt, attempt_started_at, captured_at, views, likes, comments)
			SELECT p.id, '1h', p.workspace_id, p.channel_id, p.external_post_id, p.published_at, p.published_at,
				'done', 0, now(), $5, $2, $3, $4
			FROM post p WHERE p.id = $1`,
			[postId, reading.views, reading.likes, reading.comments, capturedAt],
		);
	});
}

/** An account sample of the channel with this handle, as the metrics job writes it. */
export async function addChannelSampleFor(
	email: string,
	handle: string,
	sample: { followers: number | null; capturedAt: Date },
): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query(
			`INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers)
			SELECT c.workspace_id, c.id, $3::timestamptz::date, $3, $4
			FROM channel c JOIN workspace w ON w.id = c.workspace_id JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1 AND c.handle = $2`,
			[email, handle, sample.capturedAt, sample.followers],
		);
	});
}

/** An account sample with an audience, as the metrics job writes it for a YouTube channel. */
export async function addChannelAudienceFor(
	email: string,
	handle: string,
	sample: {
		capturedAt: Date;
		audience: { ageGroup: string; gender: string; percent: number }[];
	},
): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query(
			`INSERT INTO channel_metric_sample (workspace_id, channel_id, day, captured_at, followers, audience)
			SELECT c.workspace_id, c.id, $3::timestamptz::date, $3, 100, $4::jsonb
			FROM channel c JOIN workspace w ON w.id = c.workspace_id JOIN "user" u ON u.id = w.owner_user_id
			WHERE u.email = $1 AND c.handle = $2`,
			[email, handle, sample.capturedAt, JSON.stringify(sample.audience)],
		);
	});
}

/** One reading row of a published post, in any state, as the metrics job leaves it. */
export async function addPostSampleFor(
	postId: string,
	sample: {
		key: "1h" | "24h" | "7d" | "30d";
		state: "pending" | "blocked" | "done" | "skipped";
		reason?: string;
		dueAt: Date;
		capturedAt?: Date;
		views?: number | null;
		likes?: number | null;
		comments?: number | null;
		shares?: number | null;
		watchMinutes?: number | null;
		averageViewSeconds?: number | null;
		averageViewPercent?: number | null;
	},
): Promise<void> {
	await withStepDb(dbConfig, async () => {
		await getDb().query(
			`INSERT INTO post_metric_sample (post_id, sample_key, workspace_id, channel_id, external_post_id,
				published_at, due_at, state, reason, attempt, attempt_started_at, captured_at, views, likes, comments,
				shares, watch_minutes, average_view_seconds, average_view_percent)
			SELECT p.id, $2, p.workspace_id, p.channel_id, p.external_post_id, p.published_at, $3, $4, $5, 0, now(),
				$6, $7, $8, $9, $10, $11, $12, $13
			FROM post p WHERE p.id = $1`,
			[
				postId,
				sample.key,
				sample.dueAt,
				sample.state,
				sample.reason ?? null,
				sample.capturedAt ?? null,
				sample.views ?? null,
				sample.likes ?? null,
				sample.comments ?? null,
				sample.shares ?? null,
				sample.watchMinutes ?? null,
				sample.averageViewSeconds ?? null,
				sample.averageViewPercent ?? null,
			],
		);
	});
}
