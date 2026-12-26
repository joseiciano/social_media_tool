import { useEffect, useRef, useState } from "react";
import { Icon } from "../icon";

let playing: HTMLVideoElement | null = null;

function startedPlaying(video: HTMLVideoElement) {
	if (playing && playing !== video) playing.pause();
	playing = video;
}

/**
 * The 16:9 area of a card: the first frame of the video and a play button that plays it in
 * place. When the browser cannot decode the file, the gradient and a play icon stay.
 */
export function VideoPreview(props: {
	videoId: string;
	name: string;
	duration: string;
	gradientClass: string;
}) {
	const element = useRef<HTMLVideoElement | null>(null);
	const [failed, setFailed] = useState(false);
	const [isPlaying, setIsPlaying] = useState(false);

	useEffect(() => {
		const video = element.current;
		if (video?.error) setFailed(true);
		return () => {
			if (video && playing === video) playing = null;
		};
	}, []);

	const toggle = () => {
		const video = element.current;
		if (!video) return;
		if (video.paused) {
			video.play().catch((cause: unknown) => {
				if (
					cause instanceof DOMException &&
					cause.name === "NotSupportedError"
				) {
					setFailed(true);
				}
			});
		} else {
			video.pause();
		}
	};

	return (
		<div
			className={`relative grid aspect-video place-items-center overflow-hidden bg-gradient-to-br text-white/90 ${props.gradientClass}`}
		>
			{failed ? (
				<Icon name="play" className="h-8 w-8" />
			) : (
				<>
					<video
						ref={element}
						src={`/files/videos/${props.videoId}#t=0.001`}
						preload="metadata"
						playsInline
						className="absolute inset-0 h-full w-full bg-black object-contain"
						onError={() => setFailed(true)}
						onPlay={(event) => {
							startedPlaying(event.currentTarget);
							setIsPlaying(true);
						}}
						onPause={() => setIsPlaying(false)}
						onEnded={() => setIsPlaying(false)}
					>
						<track kind="captions" />
					</video>
					<button
						type="button"
						onClick={toggle}
						aria-label={`${isPlaying ? "Pause" : "Play"} ${props.name}`}
						className="group absolute inset-0 grid place-items-center focus-visible:outline-none"
					>
						<span
							className={`grid h-12 w-12 place-items-center rounded-full bg-black/60 text-white ring-white group-focus-visible:ring-4 ${isPlaying ? "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" : ""}`}
						>
							<Icon name={isPlaying ? "pause" : "play"} className="h-6 w-6" />
						</span>
					</button>
				</>
			)}
			<span className="pointer-events-none absolute right-2 bottom-2 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white tabular-nums">
				<span className="sr-only">Length </span>
				{props.duration}
			</span>
		</div>
	);
}
