export const CLEANUP_PHASES = ["stop", "vendor", "revoke", "storage"] as const;

/**
 * `stop`: stop new work (cancel publish jobs). `vendor`: remove vendor-side state while platform tokens still work.
 * `revoke`: revoke platform tokens. `storage`: delete R2 objects. Every step of a phase finishes before the next phase starts.
 */
export type CleanupPhase = (typeof CLEANUP_PHASES)[number];

type SummaryEntry = {
	name: string;
	/** The lines for the confirmation, for example "6 scheduled posts are cancelled and never publish." Return no line when the count is 0. */
	summarize: (workspaceId: string) => Promise<string[]>;
};

/** `phase` and `cleanup` go together: an entry with only one of them does not type-check. */
export type AccountCleanup =
	| (SummaryEntry & { phase?: never; cleanup?: never })
	| (SummaryEntry & {
			phase: CleanupPhase;
			/** Removes vendor-side and storage state. Must be safe to run more than once. */
			cleanup: (workspaceId: string) => Promise<void>;
	  });

export class DuplicateAccountCleanupError extends Error {
	readonly code = "DUPLICATE_ACCOUNT_CLEANUP";

	constructor(name: string) {
		super(`An account cleanup named "${name}" is already registered`);
		this.name = "DuplicateAccountCleanupError";
	}
}

const entries: AccountCleanup[] = [];

/** Adds one module's entry. Returns a function that removes it again (for tests). Throws on a duplicate name. */
export function registerAccountCleanup(entry: AccountCleanup): () => void {
	if (entries.some((existing) => existing.name === entry.name)) {
		throw new DuplicateAccountCleanupError(entry.name);
	}
	entries.push(entry);
	return () => {
		const index = entries.indexOf(entry);
		if (index !== -1) entries.splice(index, 1);
	};
}

export type PhasedAccountCleanup = {
	name: string;
	phase: CleanupPhase;
	cleanup: (workspaceId: string) => Promise<void>;
};

/** Entries that have a cleanup, in phase order (registration order inside a phase). */
export function listAccountCleanups(): PhasedAccountCleanup[] {
	const phased: PhasedAccountCleanup[] = [];
	for (const phase of CLEANUP_PHASES) {
		for (const entry of entries) {
			if (entry.phase === phase) {
				phased.push({ name: entry.name, phase, cleanup: entry.cleanup });
			}
		}
	}
	return phased;
}

/** Every module's summary lines, in registration order. A module with no line adds nothing. */
export async function summarizeAccountDeletion(
	workspaceId: string,
): Promise<string[]> {
	const lines: string[] = [];
	for (const entry of entries) {
		lines.push(...(await entry.summarize(workspaceId)));
	}
	return lines;
}
