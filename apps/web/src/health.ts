import { getDb } from "@app/db";
import { HEARTBEAT_MAX_AGE_MS, readHeartbeat } from "@app/jobs";
import { z } from "zod";

export const HealthBody = z.object({
	status: z.enum(["ok", "down"]),
	jobs: z.enum(["up", "down"]),
	heartbeat: z.object({
		at: z.iso.datetime().nullable(),
		ageSeconds: z.number().int().nullable(),
	}),
	database: z.enum(["up", "down"]).optional(),
});

export type HealthBody = z.infer<typeof HealthBody>;

/**
 * Reads KV only. With `deep`, also runs SELECT 1 through getDb(), which needs
 * a request or step db scope. Returns 503 when jobs or (deep) Postgres are down.
 */
export async function handleHealth(
	url: URL,
	kv: KVNamespace,
	now: Date = new Date(),
): Promise<Response> {
	const beat = await readHeartbeat(kv);
	const ageMs = beat ? now.getTime() - beat.getTime() : null;
	const jobsUp = ageMs !== null && ageMs <= HEARTBEAT_MAX_AGE_MS;
	const body: HealthBody = {
		status: jobsUp ? "ok" : "down",
		jobs: jobsUp ? "up" : "down",
		heartbeat: {
			at: beat ? beat.toISOString() : null,
			ageSeconds: ageMs === null ? null : Math.max(0, Math.floor(ageMs / 1000)),
		},
	};
	if (url.searchParams.get("deep") === "1") {
		body.database = (await checkDatabase()) ? "up" : "down";
		if (body.database === "down") body.status = "down";
	}
	return Response.json(body, { status: body.status === "ok" ? 200 : 503 });
}

async function checkDatabase(): Promise<boolean> {
	try {
		await getDb().query("SELECT 1");
		return true;
	} catch (error) {
		console.error(
			JSON.stringify({
				level: "error",
				msg: "health_db_failed",
				error: error instanceof Error ? error.message : String(error),
			}),
		);
		return false;
	}
}
