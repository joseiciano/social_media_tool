export const KEY_BYTES = 32;
const KEY_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

export type KeyRing = {
	currentKeyId: string;
	currentKey: CryptoKey;
	/** Every key by id, the current one included. */
	byId: ReadonlyMap<string, CryptoKey>;
};

function decodeKey(value: string): Uint8Array<ArrayBuffer> {
	if (!KEY_PATTERN.test(value)) {
		throw new Error(
			`Encryption key must be canonical base64 of ${KEY_BYTES} bytes.`,
		);
	}
	const binary = atob(value);
	const bytes = new Uint8Array(KEY_BYTES);
	for (let i = 0; i < KEY_BYTES; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/** True when `value` is base64 of exactly 32 bytes. */
export function isValidKey(value: string): boolean {
	try {
		decodeKey(value);
		return true;
	} catch {
		return false;
	}
}

/** The first 8 hex characters of the SHA-256 of the raw key bytes. */
export async function keyIdOf(base64Key: string): Promise<string> {
	return keyIdOfBytes(decodeKey(base64Key));
}

async function keyIdOfBytes(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	let hex = "";
	for (const byte of digest.subarray(0, 4)) {
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
}

async function importKey(bytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
		"encrypt",
		"decrypt",
	]);
}

/**
 * Builds a key ring from `TOKEN_ENCRYPTION_KEY` (current: every write) and
 * `TOKEN_ENCRYPTION_KEY_PREVIOUS` (read only).
 */
export async function createKeyRing(input: {
	current: string;
	previous?: string | undefined;
}): Promise<KeyRing> {
	const currentBytes = decodeKey(input.current);
	const currentKeyId = await keyIdOfBytes(currentBytes);
	const currentKey = await importKey(currentBytes);
	const byId = new Map<string, CryptoKey>([[currentKeyId, currentKey]]);
	if (input.previous) {
		const previousBytes = decodeKey(input.previous);
		byId.set(await keyIdOfBytes(previousBytes), await importKey(previousBytes));
	}
	return { currentKeyId, currentKey, byId };
}
