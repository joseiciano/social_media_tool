import { describeResetError, RESET_UNAVAILABLE_MESSAGE } from "@app/auth";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../auth-client";
import { AuthCard } from "../components/auth-card";
import { ForgotPasswordForm } from "../components/forgot-password-form";
import { Notice } from "../components/notice";
import { getResetEnabled } from "../reset-enabled";
import { validateForgotPassword } from "../reset-input";

export const Route = createFileRoute("/forgot-password")({
	loader: () => getResetEnabled(),
	component: ForgotPasswordPage,
});

const backToSignIn = (
	<Link
		to="/sign-in"
		className="font-medium text-indigo-700 underline dark:text-indigo-300"
	>
		Back to sign in
	</Link>
);

function ForgotPasswordPage() {
	const resetEnabled = Route.useLoaderData();
	const [email, setEmail] = useState("");
	const [error, setError] = useState<string | undefined>();
	const [formError, setFormError] = useState<string | null>(null);
	const [sentTo, setSentTo] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	async function submit() {
		setFormError(null);
		const checked = validateForgotPassword({ email: email.trim() });
		if (!checked.ok) {
			setError(checked.error);
			return;
		}
		setError(undefined);
		setPending(true);
		try {
			const result = await authClient.requestPasswordReset({
				email: checked.email,
				redirectTo: "/reset-password",
			});
			if (result.error) {
				setFormError(describeResetError(result.error));
				return;
			}
			setSentTo(checked.email);
		} catch {
			setFormError(describeResetError({}));
		} finally {
			setPending(false);
		}
	}

	return (
		<AuthCard title="Reset your password" footer={backToSignIn}>
			{!resetEnabled ? (
				<Notice kind="error">{RESET_UNAVAILABLE_MESSAGE}</Notice>
			) : sentTo ? (
				<Notice kind="ok">
					{`If an account exists for ${sentTo}, we sent a reset link. It expires in 1 hour.`}
				</Notice>
			) : (
				<ForgotPasswordForm
					email={email}
					error={error}
					formError={formError}
					pending={pending}
					onEmailChange={setEmail}
					onSubmit={submit}
				/>
			)}
		</AuthCard>
	);
}
