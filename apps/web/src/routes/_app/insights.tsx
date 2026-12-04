import { createFileRoute } from "@tanstack/react-router";
import { AreaPage } from "../../components/area-page";

export const Route = createFileRoute("/_app/insights")({
	component: InsightsPage,
});

function InsightsPage() {
	return (
		<AreaPage
			title="Insights"
			empty={{
				icon: "insights",
				title: "No insights yet",
				description:
					"Views, likes and comments for your posts show here after they are published.",
			}}
		/>
	);
}
