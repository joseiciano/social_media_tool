type Fields = {
	provider?: string;
	credentialId?: string;
	channelId?: string;
	workspaceId?: string;
	requestId?: string;
	reason?: string;
};

/** One structured line per event. Callers pass ids and a reason class only: never a token, code, verifier or vendor body. */
export function logConnectEvent(msg: string, fields: Fields): void {
	console.log(JSON.stringify({ level: "info", msg, ...fields }));
}
