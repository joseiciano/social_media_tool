import { createFileRoute, redirect } from "@tanstack/react-router";
import { requireSignedIn } from "../route-guard";

export const Route = createFileRoute("/")({
	beforeLoad: async ({ location }) => {
		await requireSignedIn(location);
		throw redirect({ to: "/channels" });
	},
});
