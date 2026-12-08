import { createFileRoute } from "@tanstack/react-router";
import { AreaPage } from "../../components/area-page";

export const Route = createFileRoute("/_app/channels")({
	component: ChannelsPage,
});

function ChannelsPage() {
	return (
		<AreaPage
			title="Channels"
			empty={{
				icon: "channels",
				title: "No channels yet",
				description:
					"Connect your LinkedIn, X, TikTok, Bluesky and YouTube accounts and group them into profiles. Then you can post to all of them from one place.",
			}}
		/>
	);
}
