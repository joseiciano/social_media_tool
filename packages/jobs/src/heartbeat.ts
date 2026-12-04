import { z } from "zod";

export const HEARTBEAT_KEY = "heartbeat:last";
export const HEARTBEAT_MAX_AGE_MS = 15 * 60 * 1000;

const Timestamp = z.iso.datetime();

/** Writes the heartbeat timestamp to KV. Never touches Postgres. */
export async function writeHeartbeat(
	kv: KVNamespace,
	now: Date,
): Promise<void> {
	await kv.put(HEARTBEAT_KEY, now.toISOString());
}

/** Reads the last heartbeat time, or null when it is missing or malformed. */
export async function readHeartbeat(kv: KVNamespace): Promise<Date | null> {
	const raw = await kv.get(HEARTBEAT_KEY);
	const parsed = Timestamp.safeParse(raw);
	return parsed.success ? new Date(parsed.data) : null;
}
