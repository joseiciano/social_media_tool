/** A guarded status change found no row: the post changed, or belongs to another workspace. */
export class PostChangedError extends Error {
	readonly code = "POST_CHANGED";

	constructor() {
		super("This post changed. Reload the Queue.");
		this.name = "PostChangedError";
	}
}
