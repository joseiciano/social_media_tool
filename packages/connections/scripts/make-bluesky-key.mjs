#!/usr/bin/env node
// Prints one new ES256 JWK with a `kid`, for the secret BLUESKY_CLIENT_PRIVATE_JWK.
// Usage: node packages/connections/scripts/make-bluesky-key.mjs
// Then: pnpm exec wrangler secret put BLUESKY_CLIENT_PRIVATE_JWK --name app-web (and --name app-jobs)
import { pathToFileURL } from "node:url";

/** One new ES256 private JWK as an object, with a dated `kid`. */
export async function makeBlueskyKey(now = new Date()) {
	const keyPair = await crypto.subtle.generateKey(
		{ name: "ECDSA", namedCurve: "P-256" },
		true,
		["sign", "verify"],
	);
	const { kty, crv, x, y, d } = await crypto.subtle.exportKey(
		"jwk",
		keyPair.privateKey,
	);
	const kid = `bsky-${now.toISOString().slice(0, 10)}-${crypto
		.randomUUID()
		.slice(0, 8)}`;
	return { kty, crv, x, y, d, kid, alg: "ES256", use: "sig" };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	console.log(JSON.stringify(await makeBlueskyKey()));
}
