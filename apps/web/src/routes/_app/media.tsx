import { createFileRoute } from "@tanstack/react-router";
import { AreaPage } from "../../components/area-page";

export const Route = createFileRoute("/_app/media")({
	component: MediaPage,
});

function MediaPage() {
	return (
		<AreaPage
			title="Media"
			empty={{
				icon: "media",
				title: "No videos yet",
				description:
					"Upload videos here. Each video is checked against the limits of each platform before you schedule it.",
			}}
		/>
	);
}
