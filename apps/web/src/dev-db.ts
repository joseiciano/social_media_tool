import { getDb } from "@app/db";
import { z } from "zod";

const Row = z.object({ one: z.number(), version: z.string() });

export async function handleDevDb(devRoutes: string | undefined) {
	if (devRoutes !== "1") return new Response(null, { status: 404 });
	const result = await getDb().query(
		"SELECT $1::int AS one, version() AS version",
		[1],
	);
	return Response.json(Row.parse(result.rows[0]));
}
