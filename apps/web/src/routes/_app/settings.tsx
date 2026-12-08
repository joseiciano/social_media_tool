import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/settings")({
	component: SettingsPage,
});

/** Placeholder so the account menu link works. Ticket 14 builds the page. */
function SettingsPage() {
	return <h1 className="text-2xl font-semibold">Settings</h1>;
}
