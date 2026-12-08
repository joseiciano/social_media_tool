import { describe, expect, it } from "vitest";
import {
	decryptSecret,
	encryptSecret,
	SecretDecryptionError,
} from "./encrypt-secret";
import { createKeyRing, isValidKey, keyIdOf } from "./key-ring";

function randomKey(): string {
	return btoa(
		String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
	);
}

const where = {
	table: "provider_credential",
	rowId: "row-1",
	workspaceId: "ws-1",
};
const secretJson = JSON.stringify({
	accessToken: "tok-123",
	refreshToken: "ref",
});

describe("key ring", () => {
	it("derives the key id from the first 8 hex characters of SHA-256 of the key", async () => {
		const bytes = new Uint8Array(32).fill(7);
		const key = btoa(String.fromCharCode(...bytes));
		const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
		const expected = [...digest]
			.map((b) => b.toString(16).padStart(2, "0"))
			.join("")
			.slice(0, 8);
		expect(await keyIdOf(key)).toBe(expected);
		expect((await createKeyRing({ current: key })).currentKeyId).toBe(expected);
	});

	it("validates key length and base64", async () => {
		expect(isValidKey(randomKey())).toBe(true);
		expect(isValidKey(btoa("short"))).toBe(false);
		expect(isValidKey("%%%")).toBe(false);
		await expect(createKeyRing({ current: btoa("short") })).rejects.toThrow(
			"32 bytes",
		);
		await expect(createKeyRing({ current: "%%%" })).rejects.toThrow(
			"canonical base64",
		);
		await expect(
			createKeyRing({ current: randomKey(), previous: "short" }),
		).rejects.toThrow();
	});
});

describe("encryptSecret and decryptSecret", () => {
	it("round trips on the same table, row and workspace", async () => {
		const keyRing = await createKeyRing({ current: randomKey() });
		const { blob, secretKeyId } = await encryptSecret({
			...where,
			keyRing,
			plaintext: secretJson,
		});
		expect(secretKeyId).toBe(keyRing.currentKeyId);
		expect(blob[0]).toBe(1);
		const result = await decryptSecret({
			...where,
			keyRing,
			blob,
			secretKeyId,
		});
		expect(result).toEqual({ plaintext: secretJson, needsReencrypt: false });
	});

	it("does not put the plaintext in the blob", async () => {
		const keyRing = await createKeyRing({ current: randomKey() });
		const { blob } = await encryptSecret({
			...where,
			keyRing,
			plaintext: secretJson,
		});
		expect(new TextDecoder().decode(blob)).not.toContain("tok-123");
	});

	it("uses a fresh IV for each encryption", async () => {
		const keyRing = await createKeyRing({ current: randomKey() });
		const a = await encryptSecret({ ...where, keyRing, plaintext: secretJson });
		const b = await encryptSecret({ ...where, keyRing, plaintext: secretJson });
		expect(a.blob.slice(1, 13)).not.toEqual(b.blob.slice(1, 13));
		expect(a.blob).not.toEqual(b.blob);
	});

	it.each([
		["table", { table: "oauth_attempt" }],
		["row id", { rowId: "row-2" }],
		["workspace id", { workspaceId: "ws-2" }],
	])("fails when the %s differs", async (_label, change) => {
		const keyRing = await createKeyRing({ current: randomKey() });
		const { blob, secretKeyId } = await encryptSecret({
			...where,
			keyRing,
			plaintext: secretJson,
		});
		await expect(
			decryptSecret({ ...where, ...change, keyRing, blob, secretKeyId }),
		).rejects.toBeInstanceOf(SecretDecryptionError);
	});

	it("fails on a tampered blob", async () => {
		const keyRing = await createKeyRing({ current: randomKey() });
		const { blob, secretKeyId } = await encryptSecret({
			...where,
			keyRing,
			plaintext: secretJson,
		});
		const tampered = blob.slice();
		tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 1;
		await expect(
			decryptSecret({ ...where, keyRing, blob: tampered, secretKeyId }),
		).rejects.toBeInstanceOf(SecretDecryptionError);
	});

	it("rejects an unknown version, a short blob and an unknown key id with clear errors", async () => {
		const keyRing = await createKeyRing({ current: randomKey() });
		const { blob, secretKeyId } = await encryptSecret({
			...where,
			keyRing,
			plaintext: secretJson,
		});
		const v2 = blob.slice();
		v2[0] = 2;
		await expect(
			decryptSecret({ ...where, keyRing, blob: v2, secretKeyId }),
		).rejects.toThrow("unsupported format version (2)");
		await expect(
			decryptSecret({
				...where,
				keyRing,
				blob: new Uint8Array(5),
				secretKeyId,
			}),
		).rejects.toThrow("malformed");
		await expect(
			decryptSecret({ ...where, keyRing, blob, secretKeyId: "deadbeef" }),
		).rejects.toThrow("key id");
	});

	it("fails with a different key and leaks neither key nor plaintext in the error", async () => {
		const keyA = randomKey();
		const ringA = await createKeyRing({ current: keyA });
		const ringB = await createKeyRing({ current: randomKey() });
		const { blob } = await encryptSecret({
			...where,
			keyRing: ringA,
			plaintext: secretJson,
		});
		const error = await decryptSecret({
			...where,
			keyRing: ringB,
			blob,
			secretKeyId: ringB.currentKeyId,
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(SecretDecryptionError);
		const text = String((error as Error).message);
		expect(text).not.toContain(keyA);
		expect(text).not.toContain("tok-123");
	});
});

describe("secret location", () => {
	it("rejects a colon in any field so two locations never share an AAD", async () => {
		const keyRing = await createKeyRing({ current: randomKey() });
		await expect(
			encryptSecret({ ...where, table: "a:b", keyRing, plaintext: "x" }),
		).rejects.toThrow("colon");
		await expect(
			encryptSecret({ ...where, rowId: "b:c", keyRing, plaintext: "x" }),
		).rejects.toThrow("colon");
	});

	it("rejects a key with whitespace around it", () => {
		expect(isValidKey(`${randomKey()}\n`)).toBe(false);
	});
});

describe("key rotation", () => {
	it("decrypts a blob made under the previous key, flags it, and re-encrypts under the current key", async () => {
		const oldKey = randomKey();
		const newKey = randomKey();
		const oldRing = await createKeyRing({ current: oldKey });
		const rotated = await createKeyRing({ current: newKey, previous: oldKey });
		const old = await encryptSecret({
			...where,
			keyRing: oldRing,
			plaintext: secretJson,
		});
		expect(old.secretKeyId).toBe(oldRing.currentKeyId);

		const read = await decryptSecret({
			...where,
			keyRing: rotated,
			blob: old.blob,
			secretKeyId: old.secretKeyId,
		});
		expect(read).toEqual({ plaintext: secretJson, needsReencrypt: true });

		const again = await encryptSecret({
			...where,
			keyRing: rotated,
			plaintext: read.plaintext,
		});
		expect(again.secretKeyId).toBe(rotated.currentKeyId);
		expect(again.secretKeyId).not.toBe(old.secretKeyId);
		const readAgain = await decryptSecret({
			...where,
			keyRing: rotated,
			blob: again.blob,
			secretKeyId: again.secretKeyId,
		});
		expect(readAgain.needsReencrypt).toBe(false);
	});

	it("fails on a blob under the previous key when no previous key is configured", async () => {
		const oldKey = randomKey();
		const oldRing = await createKeyRing({ current: oldKey });
		const current = await createKeyRing({ current: randomKey() });
		const old = await encryptSecret({
			...where,
			keyRing: oldRing,
			plaintext: secretJson,
		});
		await expect(
			decryptSecret({
				...where,
				keyRing: current,
				blob: old.blob,
				secretKeyId: old.secretKeyId,
			}),
		).rejects.toBeInstanceOf(SecretDecryptionError);
	});
});
