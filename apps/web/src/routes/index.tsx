import { createFileRoute, Link } from "@tanstack/react-router";
import { SignedInPage } from "../components/signed-in-page";
import { requireSignedIn } from "../route-guard";

export const Route = createFileRoute("/")({
	beforeLoad: ({ location }) => requireSignedIn(location),
	component: HomePage,
});

function HomePage() {
	const { email } = Route.useRouteContext();
	return (
		<SignedInPage title="Social Media Tool" email={email}>
			<Link
				to="/queue"
				className="font-medium text-indigo-700 underline dark:text-indigo-300"
			>
				Queue
			</Link>
		</SignedInPage>
	);
}
