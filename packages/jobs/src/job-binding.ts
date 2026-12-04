import { env } from "cloudflare:workers";
import { resolveWorkflowBinding } from "./validation";

export function getJobBinding(type: string): Workflow {
	return resolveWorkflowBinding(
		env as unknown as Record<string, unknown>,
		type,
	);
}

export function isInstanceNotFound(error: unknown): boolean {
	return error instanceof Error && error.message.includes("instance.not_found");
}

export function isInstanceAlreadyExists(error: unknown): boolean {
	return (
		error instanceof Error && error.message.includes("instance.already_exists")
	);
}
