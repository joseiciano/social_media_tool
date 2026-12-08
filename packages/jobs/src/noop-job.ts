import { getDb, withStepDb } from "@app/db";
import { z } from "zod";
import { defineJob, EXEMPT_FROM_DELETION_RULE } from "./define-job";

/** Dev smoke job: runs one Postgres query. It has no workspace and no user data, so it is exempt from the deletion rule. Started by the `/__dev/workflows` routes. */
export const noopJob = defineJob({
	type: "noop",
	schema: z.object({}),
	workspaceIdOf: EXEMPT_FROM_DELETION_RULE,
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
