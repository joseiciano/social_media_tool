import { describe, expect, it } from "vitest";
import { checkFile } from "./file-check";
import { formatDuration, formatResolution, formatSize } from "./format";

describe("format", () => {
	it("shows durations as m:ss and h:mm:ss", () => {
		expect(formatDuration(5)).toBe("0:05");
		expect(formatDuration(65.4)).toBe("1:05");
		expect(formatDuration(3725)).toBe("1:02:05");
	});

	it("shows sizes in KB, MB and GB", () => {
		expect(formatSize(500)).toBe("1 KB");
		expect(formatSize(2_500_000)).toBe("2.5 MB");
		expect(formatSize(1_500_000_000)).toBe("1.50 GB");
	});

	it("shows the resolution as width by height", () => {
		expect(formatResolution(1920, 1080)).toBe("1920×1080");
	});
});

describe("checkFile", () => {
	it("refuses another type and a file over 1 GiB, and allows MP4, MOV and WebM in any case", () => {
		expect(checkFile({ name: "notes.txt", size: 10 })).toBe(
			"Only MP4, MOV and WebM files are supported.",
		);
		expect(checkFile({ name: "a.MOV", size: 10 })).toBeNull();
		expect(checkFile({ name: "a.webm", size: 10 })).toBeNull();
		expect(checkFile({ name: "a.mp4", size: 1024 ** 3 })).toBeNull();
		expect(checkFile({ name: "a.mp4", size: 1024 ** 3 + 1 })).toBe(
			"Videos can be up to 1 GB.",
		);
	});
});
