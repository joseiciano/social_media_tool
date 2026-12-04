import { z } from "zod";

const TimerName = z.string().regex(/^[a-z0-9-]{1,64}$/);
const Result = z.object({ ran: z.boolean() });

export type DevTimersRpc = { run(name: string): Promise<unknown> };

export async function handleDevTimer(
	devRoutes: string | undefined,
	jobs: DevTimersRpc,
	name: string,
) {
	if (devRoutes !== "1") return new Response(null, { status: 404 });
	const parsedName = TimerName.safeParse(name);
	if (!parsedName.success) {
		return Response.json({ error: "invalid_timer_name" }, { status: 400 });
	}
	const { ran } = Result.parse(await jobs.run(parsedName.data));
	if (!ran) return Response.json({ error: "unknown_timer" }, { status: 404 });
	return Response.json({ timer: parsedName.data, ran: true });
}
