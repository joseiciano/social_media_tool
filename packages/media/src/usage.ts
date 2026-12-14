import { logVideoEvent } from "./store/log";

/** The number of scheduled or publishing posts that use each video id. A video left out of the map counts 0. */
export type CountActivePosts = (
	workspaceId: string,
	videoIds: string[],
) => Promise<Map<string, number>>;

export type VideoUsageSource = {
	name: string;
	countActivePosts: CountActivePosts;
};

const sources = new Map<string, VideoUsageSource>();

/** A module reports where it uses videos at startup. A second call with the same name replaces the first. */
export function registerVideoUsage(source: VideoUsageSource): void {
	sources.set(source.name, source);
}

/** Test helper: forget every registered source. */
export function clearVideoUsage(): void {
	sources.clear();
}

/** Whether any module reports video usage. Without one, no video counts as used and the card shows no usage line. */
export function hasVideoUsageSource(): boolean {
	return sources.size > 0;
}

/**
 * The number of active posts using each video id, summed over every source. A source that throws is
 * skipped and logged, so one broken module does not block the page. With no source every count is 0.
 */
export async function countVideoUsage(
	workspaceId: string,
	videoIds: string[],
	requestId?: string,
): Promise<Map<string, number>> {
	const counts = new Map<string, number>();
	for (const id of videoIds) counts.set(id, 0);
	if (videoIds.length === 0) return counts;
	for (const source of sources.values()) {
		try {
			const values = await source.countActivePosts(workspaceId, videoIds);
			for (const id of videoIds) {
				const value = values.get(id);
				if (value !== undefined && Number.isFinite(value) && value > 0) {
					counts.set(id, (counts.get(id) ?? 0) + Math.floor(value));
				}
			}
		} catch (error) {
			logVideoEvent("video_usage_source_failed", {
				workspaceId,
				requestId,
				source: source.name,
				reason: error instanceof Error ? error.name : "unknown",
			});
		}
	}
	return counts;
}
