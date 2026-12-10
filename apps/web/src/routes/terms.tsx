import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { PublicPage } from "../legal/public-page";
import { TermsOfService } from "../legal/terms-of-service";

const rootApi = getRouteApi("__root__");

export const Route = createFileRoute("/terms")({
	head: () => ({ meta: [{ title: "Terms of Service | Social Media Tool" }] }),
	component: TermsPage,
});

function TermsPage() {
	const legal = rootApi.useLoaderData();
	return (
		<PublicPage contactEmail={legal.contactEmail}>
			<TermsOfService {...legal} />
		</PublicPage>
	);
}
