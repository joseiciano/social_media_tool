// Usage: node build-mp4.mjs <out file> [extra bytes]
// Writes the MP4 that `buildMp4` (packages/media/src/probe/test-builders.ts) builds: 640x360, 7 seconds, H.264.
import { writeFileSync } from "node:fs";
import { buildMp4 } from "../../../../packages/media/src/probe/test-builders.ts";

const [out, extra] = process.argv.slice(2);
if (!out) {
	console.error("usage: build-mp4.mjs <out file> [extra bytes]");
	process.exit(2);
}
writeFileSync(
	out,
	buildMp4({
		durationSeconds: 7,
		width: 640,
		height: 360,
		extraBytes: Number(extra ?? 0),
	}),
);
