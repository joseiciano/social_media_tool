import { getDb, withStepDb } from "@app/db";
import { z } from "zod";
import { defineJob } from "./define-job";

/** Dev smoke job: runs one Postgres query. Started by the `/__dev/workflows` routes. */
export const noopJob = defineJob({
	type: "noop",
	schema: z.object({}),
	isCurrent: async () => true,
	run: async (_payload, ctx) => {
		await ctx.step("done", () =>
			withStepDb(
				{
					connectionString: ctx.env.DATABASE_URL,
					wsProxy: ctx.env.DB_WS_PROXY,
				},
				async () => {
					await getDb().query("SELECT 1");
					return { ok: true };
				},
			),
		);
	},
});
