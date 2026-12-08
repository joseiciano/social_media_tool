type Fields = {
	provider?: string;
	credentialId?: string;
	channelId?: string;
	workspaceId?: string;
	requestId?: string;
	jobId?: string;
	reason?: string;
	/** Names of the fields a change touched, never their values. */
	changedFields?: string[];
};

/** One structured line per event. Callers pass ids and a reason class only: never a token, code, verifier or vendor body. */
export function logConnectEvent(msg: string, fields: Fields): void {
	const level =
		msg === "authorization_failed" || msg.endsWith("_failed") ? "warn" : "info";
	console.log(JSON.stringify({ level, msg, ...fields }));
}
