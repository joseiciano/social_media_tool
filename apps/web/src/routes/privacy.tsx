import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { PrivacyPolicy } from "../legal/privacy-policy";
import { PublicPage } from "../legal/public-page";

const rootApi = getRouteApi("__root__");

export const Route = createFileRoute("/privacy")({
	head: () => ({ meta: [{ title: "Privacy Policy | Social Media Tool" }] }),
	component: PrivacyPage,
});

function PrivacyPage() {
	const legal = rootApi.useLoaderData();
	return (
		<PublicPage contactEmail={legal.contactEmail}>
			<PrivacyPolicy {...legal} />
		</PublicPage>
	);
}
