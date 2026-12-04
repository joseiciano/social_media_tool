import { createFileRoute } from "@tanstack/react-router";
import { AreaPage } from "../../components/area-page";

export const Route = createFileRoute("/_app/queue")({
	component: QueuePage,
});

function QueuePage() {
	return (
		<AreaPage
			title="Queue"
			empty={{
				icon: "queue",
				title: "Nothing scheduled",
				description:
					"Your scheduled and published posts show here. Connect a channel and upload a video to schedule your first post.",
			}}
		/>
	);
}
