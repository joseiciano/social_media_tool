import { errorBodyMessage } from "./error-body";
import { UPLOAD_FAILED_MESSAGE } from "./file-check";

export const MAX_PARTS_IN_FLIGHT = 3;
export const MAX_TRIES_PER_PART = 3;
const RETRY_PAUSE_MS = 400;

export type BeginResult = {
	videoId: string;
	partSizeBytes: number;
	partCount: number;
};

export type UploadDeps = {
	fetch: typeof fetch;
	beginUpload: (input: {
		profileId: string;
		fileName: string;
		sizeBytes: number;
	}) => Promise<BeginResult>;
	completeUpload: (input: {
		videoId: string;
		parts: { partNumber: number; etag: string }[];
	}) => Promise<unknown>;
	cancelUpload: (input: { videoId: string }) => Promise<unknown>;
	/** Waits between tries of one part. Tests inject an instant one. */
	sleep?: (ms: number) => Promise<void>;
};

/** The user cancelled: the upload was stopped and cancelled on the server. */
export class UploadCancelledError extends Error {
	constructor() {
		super("Upload cancelled");
		this.name = "UploadCancelledError";
	}
}

/** A part failed every try. `message` is a sentence for the user. */
export class UploadFailedError extends Error {
	constructor(message: string = UPLOAD_FAILED_MESSAGE) {
		super(message);
		this.name = "UploadFailedError";
	}
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function messageOfResponse(response: Response): Promise<string | null> {
	try {
		return errorBodyMessage(await response.json());
	} catch {
		return null;
	}
}

async function putPart(
	deps: UploadDeps,
	videoId: string,
	partNumber: number,
	body: Blob,
	signal: AbortSignal,
): Promise<string> {
	const response = await deps.fetch(
		`/files/uploads/${videoId}/parts/${partNumber}`,
		{ method: "PUT", body, signal },
	);
	if (!response.ok) {
		throw new UploadFailedError(
			(await messageOfResponse(response)) ?? UPLOAD_FAILED_MESSAGE,
		);
	}
	const parsed: unknown = await response.json().catch(() => null);
	if (
		typeof parsed === "object" &&
		parsed !== null &&
		"etag" in parsed &&
		typeof parsed.etag === "string"
	) {
		return parsed.etag;
	}
	throw new UploadFailedError();
}

/**
 * Upload `file` into a profile: begin, send the parts (up to 3 at a time, 3 tries each), complete.
 * `onProgress` gets the fraction of bytes in completed parts. Aborting `signal` cancels the upload on
 * the server and rejects with `UploadCancelledError`. Any other failure cancels once, best effort,
 * and rethrows. Resolves with the new video id.
 */
export async function uploadVideo(input: {
	file: File;
	profileId: string;
	signal: AbortSignal;
	onProgress: (fraction: number) => void;
	deps: UploadDeps;
}): Promise<string> {
	const { file, deps, signal } = input;
	const sleep = deps.sleep ?? defaultSleep;
	if (signal.aborted) throw new UploadCancelledError();
	const stop = new AbortController();
	const stopAll = () => stop.abort();
	signal.addEventListener("abort", stopAll);
	let begun: BeginResult;
	try {
		begun = await deps.beginUpload({
			profileId: input.profileId,
			fileName: file.name,
			sizeBytes: file.size,
		});
	} catch (error) {
		signal.removeEventListener("abort", stopAll);
		throw error;
	}
	const { videoId, partSizeBytes, partCount } = begun;
	const etags: { partNumber: number; etag: string }[] = [];
	let doneBytes = 0;
	let next = 1;
	input.onProgress(0);

	async function sendPart(partNumber: number): Promise<void> {
		const start = (partNumber - 1) * partSizeBytes;
		const slice = file.slice(start, Math.min(start + partSizeBytes, file.size));
		let lastError: unknown;
		for (let attempt = 1; attempt <= MAX_TRIES_PER_PART; attempt += 1) {
			if (stop.signal.aborted) throw new UploadCancelledError();
			try {
				const etag = await putPart(
					deps,
					videoId,
					partNumber,
					slice,
					stop.signal,
				);
				etags.push({ partNumber, etag });
				doneBytes += slice.size;
				input.onProgress(file.size === 0 ? 1 : doneBytes / file.size);
				return;
			} catch (error) {
				if (stop.signal.aborted) throw new UploadCancelledError();
				lastError = error;
				if (attempt < MAX_TRIES_PER_PART) await sleep(RETRY_PAUSE_MS * attempt);
			}
		}
		throw lastError instanceof UploadFailedError
			? lastError
			: new UploadFailedError();
	}

	async function worker(): Promise<void> {
		while (next <= partCount && !stop.signal.aborted) {
			const partNumber = next;
			next += 1;
			await sendPart(partNumber);
		}
	}

	let firstFailure: unknown;
	let cancelled = false;
	const cancelOnce = async () => {
		if (cancelled) return;
		cancelled = true;
		await deps.cancelUpload({ videoId }).catch(() => undefined);
	};

	try {
		await Promise.all(
			Array.from({ length: Math.min(MAX_PARTS_IN_FLIGHT, partCount) }, () =>
				worker().catch((error: unknown) => {
					if (firstFailure === undefined) firstFailure = error;
					stop.abort();
				}),
			),
		);
		if (signal.aborted) throw new UploadCancelledError();
		if (firstFailure !== undefined) throw firstFailure;
		await deps.completeUpload({
			videoId,
			parts: etags.sort((a, b) => a.partNumber - b.partNumber),
		});
		input.onProgress(1);
		return videoId;
	} catch (error) {
		await cancelOnce();
		throw error;
	} finally {
		signal.removeEventListener("abort", stopAll);
	}
}
