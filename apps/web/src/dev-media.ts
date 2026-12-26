import { UnauthenticatedError } from "@app/auth";
import {
	openVideoSource,
	releasePublicLinks,
	VideoGoneError,
	VideoNotFoundError,
} from "@app/media";
import { z } from "zod";

export type DevMediaEnv = Pick<
	Env,
	"DEV_ROUTES" | "MEDIA" | "MEDIA_LINK_KEY" | "BETTER_AUTH_URL"
>;

type Session = { workspaceId: string };

const DEV_LINK_OWNER = "verify-drive";
const LIST_PAGE_SIZE = 1000;

const notFound = () => new Response(null, { status: 404 });
const badRequest = (error: string) => Response.json({ error }, { status: 400 });

const LinkRequest = z.strictObject({
	videoId: z.uuid(),
	label: z.string().min(1).max(200),
});

async function sessionOf(
	requireSession: () => Promise<Session>,
): Promise<Session | Response> {
	try {
		return await requireSession();
	} catch (error) {
		if (error instanceof UnauthenticatedError) {
			return Response.json({ error: "unauthenticated" }, { status: 401 });
		}
		throw error;
	}
}

/** `GET /__dev/media/keys`: every R2 key under the session workspace's prefix. */
export async function handleDevMediaKeys(input: {
	env: DevMediaEnv;
	requireSession: () => Promise<Session>;
}): Promise<Response> {
	if (input.env.DEV_ROUTES !== "1") return notFound();
	const session = await sessionOf(input.requireSession);
	if (session instanceof Response) return session;
	const keys: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await input.env.MEDIA.list({
			prefix: `${session.workspaceId}/`,
			limit: LIST_PAGE_SIZE,
			...(cursor ? { cursor } : {}),
		});
		for (const object of page.objects) keys.push(object.key);
		cursor = page.truncated ? page.cursor : undefined;
	} while (cursor);
	return Response.json({ keys });
}

async function readBody(request: Request): Promise<unknown> {
	try {
		return JSON.parse(await request.text());
	} catch {
		return undefined;
	}
}

/** `POST /__dev/media/link`: `{ videoId, label }` makes a public link for a ready video and answers `{ url }`. */
export async function handleDevMediaLinkCreate(input: {
	env: DevMediaEnv;
	request: Request;
	requireSession: () => Promise<Session>;
}): Promise<Response> {
	if (input.env.DEV_ROUTES !== "1") return notFound();
	const session = await sessionOf(input.requireSession);
	if (session instanceof Response) return session;
	const parsed = LinkRequest.safeParse(await readBody(input.request));
	if (!parsed.success) return badRequest("invalid_body");
	try {
		const source = await openVideoSource({
			env: input.env,
			workspaceId: session.workspaceId,
			videoId: parsed.data.videoId,
			linkOwner: DEV_LINK_OWNER,
			linkLabel: parsed.data.label,
		});
		return Response.json({ url: await source.publicUrl() });
	} catch (error) {
		if (
			error instanceof VideoNotFoundError ||
			error instanceof VideoGoneError
		) {
			return Response.json({ error: "video_not_found" }, { status: 404 });
		}
		throw error;
	}
}

/** `DELETE /__dev/media/link`: releases every link this route made in the session workspace; answers `{ released }`. */
export async function handleDevMediaLinkRelease(input: {
	env: DevMediaEnv;
	requireSession: () => Promise<Session>;
}): Promise<Response> {
	if (input.env.DEV_ROUTES !== "1") return notFound();
	const session = await sessionOf(input.requireSession);
	if (session instanceof Response) return session;
	const released = await releasePublicLinks({
		workspaceId: session.workspaceId,
		linkOwner: DEV_LINK_OWNER,
	});
	return Response.json({ released });
}
