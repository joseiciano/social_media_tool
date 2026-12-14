const KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;
const MAC_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export class MediaLinkKeyError extends Error {
	constructor() {
		super("MEDIA_LINK_KEY is missing or is not base64 of 32 bytes.");
		this.name = "MediaLinkKeyError";
	}
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
	const raw = atob(value);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
	return bytes;
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
	return fromBase64(value.replaceAll("-", "+").replaceAll("_", "/") + "=");
}

function toBase64Url(bytes: Uint8Array): string {
	let raw = "";
	for (const byte of bytes) raw += String.fromCharCode(byte);
	return btoa(raw).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function importKey(
	key: string | undefined,
	usage: "sign" | "verify",
): Promise<CryptoKey> {
	if (typeof key !== "string" || !KEY_PATTERN.test(key)) {
		throw new MediaLinkKeyError();
	}
	return crypto.subtle.importKey(
		"raw",
		fromBase64(key),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		[usage],
	);
}

/** The `mac` of a link id: base64url HMAC-SHA256 under `MEDIA_LINK_KEY`. */
export async function deriveMac(
	key: string | undefined,
	linkId: string,
): Promise<string> {
	const signature = await crypto.subtle.sign(
		"HMAC",
		await importKey(key, "sign"),
		new TextEncoder().encode(linkId),
	);
	return toBase64Url(new Uint8Array(signature));
}

/** Constant-time check of a `mac` through HMAC verify. A malformed `mac` is false. */
export async function verifyMac(
	key: string | undefined,
	linkId: string,
	mac: string,
): Promise<boolean> {
	const cryptoKey = await importKey(key, "verify");
	if (!MAC_PATTERN.test(mac)) return false;
	return crypto.subtle.verify(
		"HMAC",
		cryptoKey,
		fromBase64Url(mac),
		new TextEncoder().encode(linkId),
	);
}
