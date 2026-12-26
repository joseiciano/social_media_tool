import type { KeyRing } from "./key-ring";

const BLOB_VERSION = 1;
const IV_BYTES = 12;

/** Where a blob is stored. Binds the blob to one row: a copy elsewhere does not decrypt. */
export type SecretLocation = {
	table: string;
	rowId: string;
	workspaceId: string;
};

/** Thrown for every decrypt failure. Carries no plaintext, no key and no blob. */
export class SecretDecryptionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SecretDecryptionError";
	}
}

function aadOf(location: SecretLocation): Uint8Array<ArrayBuffer> {
	for (const part of [location.table, location.rowId, location.workspaceId]) {
		if (part.includes(":")) {
			throw new Error("A secret location field must not contain a colon.");
		}
	}
	return new TextEncoder().encode(
		`${location.table}:${location.rowId}:${location.workspaceId}`,
	);
}

/** Encrypts under the current key. Returns the blob and the key id to store in `secret_key_id`. */
export async function encryptSecret(
	input: SecretLocation & { keyRing: KeyRing; plaintext: string },
): Promise<{ blob: Uint8Array<ArrayBuffer>; secretKeyId: string }> {
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv, additionalData: aadOf(input) },
			input.keyRing.currentKey,
			new TextEncoder().encode(input.plaintext),
		),
	);
	const blob = new Uint8Array(1 + IV_BYTES + ciphertext.length);
	blob[0] = BLOB_VERSION;
	blob.set(iv, 1);
	blob.set(ciphertext, 1 + IV_BYTES);
	return { blob, secretKeyId: input.keyRing.currentKeyId };
}

/**
 * Decrypts with the key named by `secretKeyId`. `needsReencrypt` is true when that key is not the
 * current one, so the caller writes the secret back with `encryptSecret`.
 */
export async function decryptSecret(
	input: SecretLocation & {
		keyRing: KeyRing;
		blob: Uint8Array;
		secretKeyId: string;
	},
): Promise<{ plaintext: string; needsReencrypt: boolean }> {
	const { blob } = input;
	if (blob.length < 1 + IV_BYTES + 16) {
		throw new SecretDecryptionError("The stored secret is malformed.");
	}
	if (blob[0] !== BLOB_VERSION) {
		throw new SecretDecryptionError(
			`The stored secret has an unsupported format version (${blob[0]}).`,
		);
	}
	const key = input.keyRing.byId.get(input.secretKeyId);
	if (!key) {
		throw new SecretDecryptionError(
			"No encryption key matches the stored secret key id.",
		);
	}
	try {
		const plaintext = await crypto.subtle.decrypt(
			{
				name: "AES-GCM",
				iv: blob.slice(1, 1 + IV_BYTES),
				additionalData: aadOf(input),
			},
			key,
			blob.slice(1 + IV_BYTES),
		);
		return {
			plaintext: new TextDecoder().decode(plaintext),
			needsReencrypt: input.secretKeyId !== input.keyRing.currentKeyId,
		};
	} catch {
		throw new SecretDecryptionError(
			"The stored secret could not be decrypted.",
		);
	}
}
