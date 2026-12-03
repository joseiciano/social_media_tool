import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
} from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";

export type NoopWorkflowParams = { sleepSeconds?: number };

export class NoopWorkflow extends WorkflowEntrypoint<Env, NoopWorkflowParams> {
	async run(event: WorkflowEvent<NoopWorkflowParams>, step: WorkflowStep) {
		const sleepSeconds = event.payload.sleepSeconds ?? 0;
		if (sleepSeconds > 0) {
			await step.sleep("wait", `${sleepSeconds} seconds`);
		}
		return await step.do("done", async () =>
			withStepDb(
				{
					connectionString: this.env.DATABASE_URL,
					wsProxy: this.env.DB_WS_PROXY,
				},
				async () => {
					await getDb().query("SELECT 1");
					return { ok: true };
				},
			),
		);
	}
}

export default {
	async fetch() {
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
