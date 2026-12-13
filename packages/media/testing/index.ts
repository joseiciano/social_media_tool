export { webm as realWebm } from "../src/probe/real-fixtures";
export {
	type BuildMp4Options,
	type BuildWebmOptions,
	buildMp4,
	buildMp4Parts,
	buildWebm,
	type Mp4Parts,
} from "../src/probe/test-builders";
export {
	createFakeVideoSource,
	FAKE_PUBLIC_URL,
} from "./fake-video-source";
export { checkVideoSourceRanges, collect } from "./video-source-cases";
