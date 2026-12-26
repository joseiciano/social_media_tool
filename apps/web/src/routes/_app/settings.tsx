import { describeResetError } from "@app/auth";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../../auth-client";
import { AccountSection } from "../../components/account-section";
import { DeleteAccount } from "../../components/delete-account";
import { SettingsSection } from "../../components/settings-section";
import { ThemeSwitch } from "../../components/theme-switch";
import { getResetEnabled } from "../../reset-enabled";

export const Route = createFileRoute("/_app/settings")({
	loader: () => getResetEnabled(),
	component: SettingsPage,
});

const legalLinkClass =
	"underline underline-offset-2 hover:text-slate-900 dark:hover:text-slate-100";

type ResetMessage = { kind: "ok" | "error"; text: string };

function SettingsPage() {
	const { email } = Route.useRouteContext();
	const resetEnabled = Route.useLoaderData();
	const [resetPending, setResetPending] = useState(false);
	const [resetMessage, setResetMessage] = useState<ResetMessage | null>(null);

	const [signOutError, setSignOutError] = useState<string | null>(null);

	async function reset() {
		setResetMessage(null);
		setResetPending(true);
		try {
			const result = await authClient.requestPasswordReset({
				email,
				redirectTo: "/reset-password",
			});
			setResetMessage(
				result.error
					? { kind: "error", text: describeResetError(result.error) }
					: {
							kind: "ok",
							text: `We sent a reset link to ${email}. It expires in 1 hour.`,
						},
			);
		} catch {
			setResetMessage({ kind: "error", text: describeResetError({}) });
		} finally {
			setResetPending(false);
		}
	}

	async function signOut() {
		setSignOutError(null);
		try {
			const { error } = await authClient.signOut();
			if (error) throw new Error(error.message);
			window.location.assign("/sign-in");
		} catch {
			setResetMessage({
				kind: "error",
				text: "Could not sign out. Try again.",
			});
		}
	}

	return (
		<>
			<h1 className="text-2xl font-semibold">Settings</h1>
			<div className="mt-6 max-w-2xl">
				<SettingsSection
					id="appearance"
					title="Appearance"
					description="How the app looks on this device."
				>
					<div className="flex items-center justify-between gap-4">
						<div>
							<p id="dark-label" className="text-sm font-medium">
								Dark mode
							</p>
							<p className="text-xs text-slate-600 dark:text-slate-400">
								Uses dark colors. Saved on this device.
							</p>
						</div>
						<ThemeSwitch labelId="dark-label" />
					</div>
				</SettingsSection>
				<AccountSection
					email={email}
					resetEnabled={resetEnabled}
					resetPending={resetPending}
					resetMessage={resetMessage}
					signOutError={signOutError}
					onReset={reset}
					onSignOut={signOut}
				/>
				<SettingsSection
					id="delete"
					title="Delete account"
					description="Permanently delete your account and all its data."
					danger
				>
					<DeleteAccount email={email} />
				</SettingsSection>
				<nav
					aria-label="Legal"
					className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-slate-600 dark:text-slate-400"
				>
					<Link to="/privacy" className={legalLinkClass}>
						Privacy Policy
					</Link>
					<Link to="/terms" className={legalLinkClass}>
						Terms of Service
					</Link>
				</nav>
			</div>
		</>
	);
}
