import { createFileRoute } from "@tanstack/react-router";
import { SignedInPage } from "../components/signed-in-page";
import { requireSignedIn } from "../route-guard";

export const Route = createFileRoute("/queue")({
	beforeLoad: ({ location }) => requireSignedIn(location),
	component: QueuePage,
});

function QueuePage() {
	const { email } = Route.useRouteContext();
	return <SignedInPage title="Queue" email={email} />;
}
