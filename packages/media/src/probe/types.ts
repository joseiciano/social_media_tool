export type VideoContainer = "mp4" | "mov" | "webm";
export type VideoCodec = "h264" | "h265" | "vp8" | "vp9" | "av1" | "other";
export type AudioCodec = "aac" | "opus" | "vorbis" | "other";

export type VideoProbe = {
	container: VideoContainer;
	durationSeconds: number;
	width: number;
	height: number;
	videoCodec: VideoCodec;
	audioCodec: AudioCodec | null;
	frameRate: number | null;
};
