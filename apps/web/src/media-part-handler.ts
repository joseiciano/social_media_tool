import { UnauthenticatedError } from "@app/auth";
import { uploadPart } from "@app/media";
import { mediaErrorResponse } from "./media-errors";

type Session = { userId: string; workspaceId: string };

function error(status: number, code: string, message: string): Response {
	return Response.json({ error: { code, message } }, { status });
}

/**
 * `PUT /files/uploads/<videoId>/parts/<n>`: session, then the `Origin` header (the app's own
 * origin), then the part. The part's size is checked against the declared file size, never
 * against a client value alone.
 */
export async function handleUploadPart(input: {
	env: Env;
	request: Request;
	videoId: string;
	partNumber: string;
	requireSession: () => Promise<Session>;
	requestId?: string;
}): Promise<Response> {
	let session: Session;
	try {
		session = await input.requireSession();
	} catch (cause) {
		if (cause instanceof UnauthenticatedError)
			return error(401, "UNAUTHENTICATED", "Not signed in");
		throw cause;
	}
	const origin = input.request.headers.get("origin");
	if (origin === null || origin !== new URL(input.env.BETTER_AUTH_URL).origin) {
		return error(403, "BAD_ORIGIN", "This request is not allowed.");
	}
	if (!/^[1-9][0-9]{0,5}$/.test(input.partNumber)) {
		return error(400, "UPLOAD_PART_SIZE", "The upload failed. Try again.");
	}
	const header = input.request.headers.get("content-length");
	const contentLength =
		header !== null && /^[0-9]+$/.test(header) ? Number(header) : null;
	try {
		const { etag } = await uploadPart({
			env: input.env,
			workspaceId: session.workspaceId,
			videoId: input.videoId,
			partNumber: Number(input.partNumber),
			contentLength,
			body: input.request.body,
			...(input.requestId ? { requestId: input.requestId } : {}),
		});
		return Response.json(
			{ etag },
			{ headers: { "cache-control": "no-store" } },
		);
	} catch (cause) {
		const response = mediaErrorResponse(cause);
		if (response) return response;
		throw cause;
	}
}
