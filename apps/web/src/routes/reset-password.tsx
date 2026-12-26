import { describeResetError, INVALID_RESET_LINK_MESSAGE } from "@app/auth";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../auth-client";
import { AuthCard } from "../components/auth-card";
import { Notice } from "../components/notice";
import { ResetPasswordForm } from "../components/reset-password-form";
import { ResetPasswordSearch, validateNewPassword } from "../reset-input";

export const Route = createFileRoute("/reset-password")({
	validateSearch: ResetPasswordSearch,
	component: ResetPasswordPage,
});

const linkClass = "font-medium text-indigo-700 underline dark:text-indigo-300";

function ResetPasswordPage() {
	const { token, error: linkError } = Route.useSearch();
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | undefined>();
	const [formError, setFormError] = useState<string | null>(null);
	const [done, setDone] = useState(false);
	const [linkInvalid, setLinkInvalid] = useState(false);
	const [pending, setPending] = useState(false);

	async function submit() {
		if (!token) return;
		setFormError(null);
		const checked = validateNewPassword({ password });
		if (!checked.ok) {
			setError(checked.error);
			return;
		}
		setError(undefined);
		setPending(true);
		try {
			const result = await authClient.resetPassword({
				newPassword: checked.password,
				token,
			});
			if (result.error?.code === "INVALID_TOKEN") {
				setLinkInvalid(true);
				return;
			}
			if (result.error) {
				setFormError(describeResetError(result.error));
				return;
			}
			setDone(true);
		} catch {
			setFormError(describeResetError({}));
		} finally {
			setPending(false);
		}
	}

	if (done) {
		return (
			<AuthCard
				title="Password changed"
				footer={
					<Link to="/sign-in" className={linkClass}>
						Sign in
					</Link>
				}
			>
				<Notice kind="ok">Your password is changed. Sign in with it.</Notice>
			</AuthCard>
		);
	}

	if (!token || linkError || linkInvalid) {
		return (
			<AuthCard
				title="Choose a new password"
				footer={
					<Link to="/forgot-password" className={linkClass}>
						Request a new link
					</Link>
				}
			>
				<Notice kind="error">{INVALID_RESET_LINK_MESSAGE}</Notice>
			</AuthCard>
		);
	}

	return (
		<AuthCard
			title="Choose a new password"
			footer={
				<Link to="/sign-in" className={linkClass}>
					Back to sign in
				</Link>
			}
		>
			<ResetPasswordForm
				password={password}
				error={error}
				formError={formError}
				pending={pending}
				onPasswordChange={setPassword}
				onSubmit={submit}
			/>
		</AuthCard>
	);
}
