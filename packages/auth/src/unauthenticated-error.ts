/** Thrown by requireSession when the request has no valid session. The web layer maps it to a redirect or 401. */
export class UnauthenticatedError extends Error {
	readonly code = "UNAUTHENTICATED";

	constructor() {
		super("Not signed in");
		this.name = "UnauthenticatedError";
	}
}
