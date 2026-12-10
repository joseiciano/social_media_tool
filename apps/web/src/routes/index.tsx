import { createFileRoute, getRouteApi, redirect } from "@tanstack/react-router";
import { HomePage } from "../components/home-page";
import { PublicPage } from "../legal/public-page";
import { isSignedIn } from "../route-guard";

const rootApi = getRouteApi("__root__");

export const Route = createFileRoute("/")({
	beforeLoad: async () => {
		if (await isSignedIn()) throw redirect({ to: "/channels" });
	},
	component: HomeRoute,
});

function HomeRoute() {
	const legal = rootApi.useLoaderData();
	return (
		<PublicPage contactEmail={legal.contactEmail}>
			<HomePage />
		</PublicPage>
	);
}
