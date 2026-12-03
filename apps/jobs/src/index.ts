import {
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep,
} from "cloudflare:workers";

export type NoopWorkflowParams = { sleepSeconds?: number };

export class NoopWorkflow extends WorkflowEntrypoint<Env, NoopWorkflowParams> {
	async run(event: WorkflowEvent<NoopWorkflowParams>, step: WorkflowStep) {
		const sleepSeconds = event.payload.sleepSeconds ?? 0;
		if (sleepSeconds > 0) {
			await step.sleep("wait", `${sleepSeconds} seconds`);
		}
		return await step.do("done", async () => ({ ok: true }));
	}
}

export default {
	async fetch() {
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
