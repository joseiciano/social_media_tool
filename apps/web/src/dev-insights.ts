import { UnauthenticatedError } from "@app/auth";
import { ReadNowInput, startReadingNow } from "@app/insights";

export type DevInsightsEnv = Pick<Env, "DEV_ROUTES">;

type Session = { workspaceId: string };

async function readBody(request: Request): Promise<unknown> {
	try {
		return JSON.parse(await request.text());
	} catch {
		return undefined;
	}
}

/**
 * `POST /__dev/insights/read`: `{ postId, sampleKey }` or `{ channelId }` of a pending reading in the
 * session workspace runs now instead of at its slot (the verify drive uses it). The workspace comes
 * from the session, never from the body. Answers `{ jobId }`, 404 when no pending row matches.
 */
export async function handleDevInsightsRead(input: {
	env: DevInsightsEnv;
	request: Request;
	requireSession: () => Promise<Session>;
}): Promise<Response> {
	if (input.env.DEV_ROUTES !== "1") return new Response(null, { status: 404 });
	let session: Session;
	try {
		session = await input.requireSession();
	} catch (error) {
		if (error instanceof UnauthenticatedError) {
			return Response.json({ error: "unauthenticated" }, { status: 401 });
		}
		throw error;
	}
	const parsed = ReadNowInput.safeParse(await readBody(input.request));
	if (!parsed.success) {
		return Response.json({ error: "invalid_body" }, { status: 400 });
	}
	const started = await startReadingNow(session.workspaceId, parsed.data);
	if (!started) {
		return Response.json({ error: "no_pending_reading" }, { status: 404 });
	}
	return Response.json(started);
}
