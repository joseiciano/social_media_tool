import { noopJob } from "@app/jobs";

export const NoopWorkflow = noopJob.Workflow;

export default {
	async fetch() {
		return new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
