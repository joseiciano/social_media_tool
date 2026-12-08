import { neonConfig } from "@neondatabase/serverless";

export type DbConfig = {
	/** Pooled URL in production; the local URL through wsproxy in dev. */
	connectionString: string;
	/** `host:port/path` of the local wsproxy. Unset in production. */
	wsProxy?: string;
};

export function applyNeonConfig(config: DbConfig): void {
	if (config.wsProxy) {
		const proxy = config.wsProxy;
		neonConfig.wsProxy = (host, port) => `${proxy}?address=${host}:${port}`;
		neonConfig.useSecureWebSocket = false;
		neonConfig.pipelineConnect = false;
	}
}
