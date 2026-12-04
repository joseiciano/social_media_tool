import { sentStubMail } from "@app/mail";

/** Dev route: the emails the stub transport recorded, for the browser tests. 404 unless DEV_ROUTES is 1. */
export function handleDevMail(
	devRoutes: string | undefined,
	to: string | null,
): Response {
	if (devRoutes !== "1") return new Response(null, { status: 404 });
	const mail = sentStubMail().filter((message) => !to || message.to === to);
	return Response.json(mail);
}
