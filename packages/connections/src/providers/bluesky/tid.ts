const ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";

/**
 * A record key in the TID alphabet (13 characters, first character in `2-7a-j`) built from the
 * post's idempotency key, so a retry writes the same record. Stable: the same key always gives the
 * same rkey. The top bit of the 64-bit value is cleared, as a TID requires.
 */
export async function tidOf(idempotencyKey: string): Promise<string> {
	const digest = new Uint8Array(
		await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(`bluesky-rkey:${idempotencyKey}`),
		),
	);
	let value = 0n;
	for (const byte of digest.subarray(0, 8))
		value = (value << 8n) | BigInt(byte);
	value &= 0x7fff_ffff_ffff_ffffn;
	let out = "";
	for (let index = 0; index < 13; index++) {
		out = ALPHABET[Number(value & 31n)] + out;
		value >>= 5n;
	}
	return out;
}

export const TID_PATTERN =
	/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;
