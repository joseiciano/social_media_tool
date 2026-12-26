import "@app/account-cleanups";
import { credentialExpiryJob, credentialReleaseJob } from "@app/connections";
import { channelMetricsJob, postMetricsJob } from "@app/insights";
import { assertJobsEnv, noopJob } from "@app/jobs";
import { publishPostJob } from "@app/scheduler";
import { accountDeletionJob } from "@app/workspace/account-deletion";
import { dispatchCron } from "./timers";

export { DevTimers } from "./dev-timers";

export const NoopWorkflow = noopJob.Workflow;
export const AccountDeletionWorkflow = accountDeletionJob.Workflow;
export const CredentialReleaseWorkflow = credentialReleaseJob.Workflow;
export const CredentialExpiryWorkflow = credentialExpiryJob.Workflow;
export const PublishPostWorkflow = publishPostJob.Workflow;
export const ChannelMetricsWorkflow = channelMetricsJob.Workflow;
export const PostMetricsWorkflow = postMetricsJob.Workflow;

export default {
	async fetch(_request, env) {
		assertJobsEnv(env, "fetch");
		return new Response("Not found", { status: 404 });
	},
	async scheduled(controller, env) {
		assertJobsEnv(env, "scheduled");
		await dispatchCron(controller.cron, env);
	},
} satisfies ExportedHandler<Env>;
