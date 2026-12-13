import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { EmptyState } from "../../components/empty-state";
import { checkFile } from "../../components/media/file-check";
import { MediaHeader } from "../../components/media/media-header";
import { UploadControl } from "../../components/media/upload-control";
import { uploadFailureMessage } from "../../components/media/upload-failure";
import {
	UploadCancelledError,
	type UploadDeps,
	uploadVideo,
} from "../../components/media/upload-video";
import {
	UploadingCard,
	type UploadingVideo,
} from "../../components/media/uploading-card";
import { VideoCard } from "../../components/media/video-card";
import { LiveMessage, type PageMessage } from "../../components/result-message";
import {
	beginUpload,
	cancelUpload,
	completeUpload,
	listMediaPage,
} from "../../server/media";

export const Route = createFileRoute("/_app/media")({
	loaderDeps: ({ search }) => ({ profile: search.profile }),
	loader: ({ deps }) => listMediaPage({ data: { profile: deps.profile } }),
	component: MediaPage,
});

const UPLOAD_DEPS: UploadDeps = {
	fetch: (input, init) => fetch(input, init),
	beginUpload: (data) => beginUpload({ data }),
	completeUpload: (data) => completeUpload({ data }),
	cancelUpload: (data) => cancelUpload({ data }),
};

function MediaPage() {
	const { profiles, videos } = Route.useLoaderData();
	const { profile: profileParam } = Route.useSearch();
	const router = useRouter();
	const selected = profiles.find((profile) => profile.id === profileParam);
	const [uploads, setUploads] = useState<UploadingVideo[]>([]);
	const [message, setMessage] = useState<PageMessage | null>(null);
	const controllers = useRef(new Map<string, AbortController>());

	useEffect(() => {
		const running = controllers.current;
		return () => {
			for (const controller of running.values()) controller.abort();
		};
	}, []);

	const profileOf = (id: string) => profiles.find((p) => p.id === id);
	const visibleUploads = uploads.filter(
		(upload) => !selected || upload.profileId === selected.id,
	);

	function removeUpload(key: string) {
		controllers.current.delete(key);
		setUploads((current) => current.filter((item) => item.key !== key));
	}

	async function start(file: File, profileId: string) {
		const refused = checkFile(file);
		if (refused) {
			setMessage({ kind: "error", text: refused });
			return;
		}
		setMessage(null);
		const key = crypto.randomUUID();
		const controller = new AbortController();
		controllers.current.set(key, controller);
		setUploads((current) => [
			{ key, profileId, name: file.name, progress: 0 },
			...current,
		]);
		try {
			await uploadVideo({
				file,
				profileId,
				signal: controller.signal,
				onProgress: (progress) =>
					setUploads((current) =>
						current.map((item) =>
							item.key === key ? { ...item, progress } : item,
						),
					),
				deps: UPLOAD_DEPS,
			});
			await router.invalidate().catch(() => undefined);
			removeUpload(key);
			setMessage({ kind: "ok", text: `Uploaded ${file.name}.` });
		} catch (error) {
			removeUpload(key);
			if (error instanceof UploadCancelledError) {
				setMessage({
					kind: "ok",
					text: `Cancelled the upload of ${file.name}.`,
				});
			} else {
				setMessage({ kind: "error", text: await uploadFailureMessage(error) });
			}
		}
	}

	const profileLabel = selected ? selected.name : "All profiles";
	const empty = videos.length === 0 && visibleUploads.length === 0;

	return (
		<>
			<MediaHeader profileLabel={profileLabel}>
				<UploadControl
					profiles={profiles}
					selected={selected}
					onPick={(file, profileId) => void start(file, profileId)}
				/>
			</MediaHeader>
			<LiveMessage message={message} />
			{empty ? (
				<EmptyState
					icon="media"
					title="No videos yet"
					description="Upload videos here. Each video is checked against the limits of each platform before you schedule it."
				/>
			) : (
				<ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
					{visibleUploads.map((upload) => (
						<UploadingCard
							key={upload.key}
							upload={upload}
							profile={profileOf(upload.profileId)}
							showProfile={!selected}
							onCancel={() => controllers.current.get(upload.key)?.abort()}
						/>
					))}
					{videos.map((video) => (
						<VideoCard
							key={video.id}
							video={video}
							profile={profileOf(video.profileId)}
							showProfile={!selected}
						/>
					))}
				</ul>
			)}
		</>
	);
}
