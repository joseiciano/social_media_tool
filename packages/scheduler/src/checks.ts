import {
	ChannelNotFoundError,
	getAdapter,
	getChannel,
	type PlatformId,
	type ProviderAdapter,
	providerDisplayName,
} from "@app/connections";
import {
	checkVideo,
	getVideo,
	VideoNotFoundError,
	type VideoRecord,
} from "@app/media";

export type PostProblem = { code: string; message: string; field?: string };
export type PostCheckResult = { ok: boolean; problems: PostProblem[] };

export type CheckPostInput = {
	env: Env;
	workspaceId: string;
	channelId: string;
	videoId: string;
	caption: string;
	/** Checked against the adapter's options schema when given. */
	options?: unknown;
	/** Injectable so a test can pass a scripted adapter (the job passes its own). */
	adapterOf?: typeof getAdapter;
};

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Caption length: the adapter's own count when it has one, else graphemes. */
export function captionLength(
	adapter: ProviderAdapter,
	platform: PlatformId,
	caption: string,
): number {
	if (adapter.countCaption) return adapter.countCaption(platform, caption);
	let count = 0;
	for (const _ of segmenter.segment(caption)) count += 1;
	return count;
}

/** The Zod issues of an options value as problems, one field id each. */
export function parseOptions(
	adapter: ProviderAdapter,
	platform: PlatformId,
	options: unknown,
): { ok: true; data: unknown } | { ok: false; problems: PostProblem[] } {
	const parsed = adapter.postOptionsSchema(platform).safeParse(options);
	if (parsed.success) return { ok: true, data: parsed.data };
	const name = providerDisplayName(platform);
	const problems = parsed.error.issues.map((issue): PostProblem => {
		const field = issue.path.length > 0 ? String(issue.path[0]) : undefined;
		return {
			code: "option_invalid",
			message: field
				? `The ${name} option "${field}" is not valid.`
				: `The ${name} options are not valid.`,
			...(field ? { field } : {}),
		};
	});
	return { ok: false, problems };
}

/**
 * The one answer for the composer and the job: whether this video and caption can go to this channel now.
 * Needs a database scope. Never throws for a bad input, never calls a platform; every refusal is a problem.
 */
export async function checkPost(
	input: CheckPostInput,
): Promise<PostCheckResult> {
	const { env, workspaceId } = input;
	const adapterOf = input.adapterOf ?? getAdapter;
	const problems: PostProblem[] = [];

	let channel: Awaited<ReturnType<typeof getChannel>>;
	try {
		channel = await getChannel(workspaceId, input.channelId);
	} catch (error) {
		if (!(error instanceof ChannelNotFoundError)) throw error;
		return {
			ok: false,
			problems: [
				{
					code: "channel_not_found",
					message: "This account is not connected.",
					field: "channel",
				},
			],
		};
	}
	const name = providerDisplayName(channel.platform);

	if (channel.status !== "active") {
		problems.push({
			code: "reconnect_needed",
			message: `Reconnect ${name} (${channel.handle}) first.`,
		});
	}

	let video: VideoRecord | null = null;
	try {
		video = await getVideo(workspaceId, input.videoId);
	} catch (error) {
		if (!(error instanceof VideoNotFoundError)) throw error;
		problems.push({
			code: "video_not_found",
			message: "The video is not in the library.",
			field: "video",
		});
	}
	if (video && video.status !== "ready") {
		problems.push({
			code: "video_not_ready",
			message: "The video is still uploading.",
			field: "video",
		});
		video = null;
	}
	if (video && video.profileId !== channel.profileId) {
		problems.push({
			code: "video_wrong_profile",
			message: `The video belongs to another profile than ${name} (${channel.handle}).`,
			field: "video",
		});
		video = null;
	}

	let adapter: ProviderAdapter | null = null;
	try {
		adapter = adapterOf(channel.provider, env);
	} catch {
		problems.push({
			code: "provider_unavailable",
			message: `${name} is not available.`,
		});
	}

	if (adapter) {
		const rules = adapter.videoRules(channel.platform);
		if (
			video &&
			video.container !== null &&
			video.durationSeconds !== null &&
			video.width !== null &&
			video.height !== null
		) {
			const result = checkVideo({
				video: {
					container: video.container,
					videoCodec: video.videoCodec,
					durationSeconds: video.durationSeconds,
					sizeBytes: video.sizeBytes,
					width: video.width,
					height: video.height,
				},
				platform: channel.platform,
				rules,
			});
			for (const problem of result.problems) {
				problems.push({ ...problem, field: "video" });
			}
		}
		if (
			captionLength(adapter, channel.platform, input.caption) >
			rules.captionMaxLength
		) {
			problems.push({
				code: "caption_too_long",
				message: `Caption too long for ${name} (max ${rules.captionMaxLength}).`,
				field: "caption",
			});
		}
		if (input.options !== undefined) {
			const parsed = parseOptions(adapter, channel.platform, input.options);
			if (!parsed.ok) problems.push(...parsed.problems);
		}
	}

	return { ok: problems.length === 0, problems };
}
