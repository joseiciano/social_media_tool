/**
 * The changes staged in the side panel of one channel. Nothing is saved until Save.
 * `publishVia` is the method to switch to; with `buffer`, `bufferChannelId` names the Buffer channel.
 */
export type StagedChanges = {
	profileId?: string;
	publishVia?: "api" | "buffer";
	bufferChannelId?: string;
};

export type ReviewLine = { id: string; what: string; effect: string | null };

export function hasStagedChanges(staged: StagedChanges): boolean {
	return staged.profileId !== undefined || staged.publishVia !== undefined;
}

/** What a switch costs or frees, shown in the review box. */
export function methodEffect(to: "api" | "buffer"): string {
	return to === "buffer"
		? "Uses 1 Buffer channel. Insights stop for this account."
		: "Frees 1 Buffer channel. Insights start at the next sync.";
}

/** "Fake API" or "Buffer". */
export function methodLabel(
	method: "api" | "buffer",
	platformName: string,
): string {
	return method === "buffer" ? "Buffer" : `${platformName} API`;
}

/**
 * The sign-in address a Buffer to API Save goes to. The staged profile rides along; the server
 * checks it again and keeps it on the sign-in attempt. It holds no token.
 */
export function switchToApiHref(input: {
	platform: string;
	channelId: string;
	handle: string;
	profileId: string | undefined;
}): string {
	const params = new URLSearchParams({
		intent: "switch_to_api",
		channel: input.channelId,
		hint: input.handle,
	});
	if (input.profileId) {
		params.set("staged", JSON.stringify({ profileId: input.profileId }));
	}
	return `/connect/${input.platform}/start?${params.toString()}`;
}

/** "<n> scheduled posts move with this account. Videos stay in <from>." Null when no scheduler reports a count. */
export function movedPostsSentence(
	queuedPosts: number,
	showQueuedPosts: boolean,
	fromName: string,
): string | null {
	if (!showQueuedPosts) return null;
	const posts =
		queuedPosts === 1
			? "1 scheduled post moves"
			: `${queuedPosts} scheduled posts move`;
	return `${posts} with this account. Videos stay in ${fromName}.`;
}

/** One line per staged change, in the order the panel shows them. */
export function reviewLines(input: {
	staged: StagedChanges;
	fromProfileName: string;
	toProfileName: string | undefined;
	queuedPosts: number;
	showQueuedPosts: boolean;
	/** With a staged `publishVia`: the current method and the platform name, for "Fake API → Buffer". */
	currentVia?: "api" | "buffer";
	platformName?: string;
}): ReviewLine[] {
	const lines: ReviewLine[] = [];
	const to = input.staged.publishVia;
	if (to !== undefined && input.currentVia && input.currentVia !== to) {
		const name = input.platformName ?? "";
		lines.push({
			id: "publish-via",
			what: `Publish with: ${methodLabel(input.currentVia, name)} → ${methodLabel(to, name)}`,
			effect: methodEffect(to),
		});
	}
	if (input.staged.profileId !== undefined && input.toProfileName) {
		lines.push({
			id: "profile",
			what: `Profile: ${input.fromProfileName} → ${input.toProfileName}`,
			effect: movedPostsSentence(
				input.queuedPosts,
				input.showQueuedPosts,
				input.fromProfileName,
			),
		});
	}
	return lines;
}
