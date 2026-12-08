/** The changes staged in the side panel of one channel. Nothing is saved until Save. Ticket 13 adds `publishVia`. */
export type StagedChanges = { profileId?: string };

export type ReviewLine = { id: string; what: string; effect: string | null };

export function hasStagedChanges(staged: StagedChanges): boolean {
	return staged.profileId !== undefined;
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
}): ReviewLine[] {
	const lines: ReviewLine[] = [];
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
