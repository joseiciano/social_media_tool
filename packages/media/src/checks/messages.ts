/** `m:ss`; a fraction of a second shows after the seconds, for example `0:00.5`. Minutes do not roll into hours. */
export function formatLimitDuration(totalSeconds: number): string {
	const whole = Math.floor(totalSeconds);
	const fraction = totalSeconds - whole;
	const minutes = Math.floor(whole / 60);
	const seconds = String(whole % 60).padStart(2, "0");
	const tail = fraction > 0 ? `.${Math.round(fraction * 10)}` : "";
	return `${minutes}:${seconds}${tail}`;
}

/** Decimal megabytes: `300 MB`, `1073.7 MB`. */
export function formatLimitSize(bytes: number): string {
	const megabytes = Math.round((bytes / 1_000_000) * 10) / 10;
	return `${megabytes} MB`;
}

const CONTAINER_LABELS: Record<string, string> = {
	mp4: "MP4",
	mov: "MOV",
	webm: "WebM",
};

const CODEC_LABELS: Record<string, string> = {
	h264: "H.264",
	h265: "H.265",
	vp8: "VP8",
	vp9: "VP9",
	av1: "AV1",
};

export function normalizeName(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function labelList(names: string[], labels: Record<string, string>): string {
	const shown = names.map((name) => labels[normalizeName(name)] ?? name);
	if (shown.length <= 1) return shown.join("");
	return `${shown.slice(0, -1).join(", ")} or ${shown[shown.length - 1]}`;
}

export const messages = {
	container: (platform: string, containers: string[]) =>
		`${platform} accepts ${labelList(containers, CONTAINER_LABELS)} only`,
	codec: (platform: string, codecs: string[]) =>
		`${platform} accepts ${labelList(codecs, CODEC_LABELS)} video only`,
	tooShort: (platform: string, minSeconds: number) =>
		`Too short for ${platform} (min ${formatLimitDuration(minSeconds)})`,
	tooLong: (platform: string, maxSeconds: number) =>
		`Too long for ${platform} (max ${formatLimitDuration(maxSeconds)})`,
	tooLarge: (platform: string, maxBytes: number) =>
		`File too large for ${platform} (max ${formatLimitSize(maxBytes)})`,
	aspectRatio: (platform: string, ratios: string[]) =>
		`Aspect ratio must be ${labelList(ratios, {})} for ${platform}`,
	sizeRange: (
		platform: string,
		range: {
			minWidth: number;
			maxWidth: number;
			minHeight: number;
			maxHeight: number;
		},
	) =>
		range.minWidth === range.minHeight && range.maxWidth === range.maxHeight
			? `Size must be ${range.minWidth} to ${range.maxWidth} pixels on each side for ${platform}`
			: `Width must be ${range.minWidth} to ${range.maxWidth} and height ${range.minHeight} to ${range.maxHeight} pixels for ${platform}`,
};
