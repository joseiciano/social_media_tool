import { UnreadableVideoError } from "./errors";

const views = new WeakMap<Uint8Array, DataView>();

function view(bytes: Uint8Array): DataView {
	let cached = views.get(bytes);
	if (!cached) {
		cached = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		views.set(bytes, cached);
	}
	return cached;
}

function check(bytes: Uint8Array, offset: number, length: number): void {
	if (
		!Number.isInteger(offset) ||
		offset < 0 ||
		offset + length > bytes.length
	) {
		throw new UnreadableVideoError("not_a_video", "read past the data");
	}
}

export function u8(bytes: Uint8Array, offset: number): number {
	check(bytes, offset, 1);
	return view(bytes).getUint8(offset);
}

export function u16(bytes: Uint8Array, offset: number): number {
	check(bytes, offset, 2);
	return view(bytes).getUint16(offset);
}

export function u32(bytes: Uint8Array, offset: number): number {
	check(bytes, offset, 4);
	return view(bytes).getUint32(offset);
}

export function i32(bytes: Uint8Array, offset: number): number {
	check(bytes, offset, 4);
	return view(bytes).getInt32(offset);
}

export function u64(bytes: Uint8Array, offset: number): number {
	check(bytes, offset, 8);
	const high = view(bytes).getUint32(offset);
	const low = view(bytes).getUint32(offset + 4);
	const value = high * 2 ** 32 + low;
	if (!Number.isSafeInteger(value)) {
		throw new UnreadableVideoError("not_a_video", "number too large");
	}
	return value;
}

export function f32(bytes: Uint8Array, offset: number): number {
	check(bytes, offset, 4);
	return view(bytes).getFloat32(offset);
}

export function f64(bytes: Uint8Array, offset: number): number {
	check(bytes, offset, 8);
	return view(bytes).getFloat64(offset);
}

export function ascii(
	bytes: Uint8Array,
	offset: number,
	length: number,
): string {
	check(bytes, offset, length);
	let text = "";
	for (let i = 0; i < length; i++) {
		text += String.fromCharCode(view(bytes).getUint8(offset + i));
	}
	return text;
}
