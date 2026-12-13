export function errorBodyMessage(body: unknown): string | null {
	if (typeof body !== "object" || body === null || !("error" in body)) {
		return null;
	}
	const error = body.error;
	if (
		typeof error === "object" &&
		error !== null &&
		"message" in error &&
		typeof error.message === "string"
	) {
		return error.message;
	}
	return null;
}
