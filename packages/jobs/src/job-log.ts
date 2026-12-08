export function logJob(
	level: "info" | "warn" | "error",
	msg: string,
	jobId: string,
	fields: Record<string, unknown> = {},
): void {
	const line = JSON.stringify({ ...fields, level, msg, jobId });
	if (level === "error") console.error(line);
	else console.log(line);
}
