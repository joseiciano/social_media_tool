import { noopJob } from "@app/jobs";
import { dispatchCron } from "./timers";

export { DevTimers } from "./dev-timers";

export const NoopWorkflow = noopJob.Workflow;

export default {
	async fetch() {
		return new Response("Not found", { status: 404 });
	},
	async scheduled(controller, env) {
		await dispatchCron(controller.cron, env);
	},
} satisfies ExportedHandler<Env>;
