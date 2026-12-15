export function makeBlueskyKey(now?: Date): Promise<{
	kty: string;
	crv: string;
	x: string;
	y: string;
	d: string;
	kid: string;
	alg: string;
	use: string;
}>;
