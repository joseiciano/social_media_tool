import {
	describeSignInError,
	RETRY_LATER_MESSAGE,
	safeRedirect,
} from "@app/auth";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../auth-client";
import { SignInForm } from "../components/sign-in-form";
import { getResetEnabled } from "../reset-enabled";
import {
	type SignInFieldErrors,
	SignInSearch,
	validateSignIn,
} from "../sign-in-input";

export const Route = createFileRoute("/sign-in")({
	validateSearch: SignInSearch,
	loader: () => getResetEnabled(),
	component: SignInPage,
});

function SignInPage() {
	const search = Route.useSearch();
	const resetEnabled = Route.useLoaderData();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [errors, setErrors] = useState<SignInFieldErrors>({});
	const [formError, setFormError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	async function submit() {
		setFormError(null);
		const checked = validateSignIn({ email: email.trim(), password });
		if (!checked.ok) {
			setErrors(checked.errors);
			return;
		}
		setErrors({});
		setPending(true);
		try {
			const { error } = await authClient.signIn.email({
				email: checked.value.email,
				password: checked.value.password,
			});
			if (error) {
				setFormError(describeSignInError(error));
				setPending(false);
				return;
			}
			window.location.assign(
				safeRedirect(search.redirect, window.location.origin),
			);
		} catch {
			setFormError(RETRY_LATER_MESSAGE);
			setPending(false);
		}
	}

	return (
		<main className="grid min-h-screen place-items-center px-4 py-10">
			<div className="w-full max-w-sm">
				<div className="flex items-center justify-center gap-2 font-semibold">
					<span
						aria-hidden="true"
						className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-600 text-sm text-white"
					>
						S
					</span>
					<span>Scheduler</span>
				</div>
				<div className="mt-6 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
					<h1 className="text-xl font-semibold">Sign in</h1>
					<SignInForm
						email={email}
						password={password}
						errors={errors}
						formError={formError}
						pending={pending}
						resetEnabled={resetEnabled}
						onEmailChange={setEmail}
						onPasswordChange={setPassword}
						onSubmit={submit}
					/>
				</div>
				<p className="mt-4 text-center text-sm text-slate-600 dark:text-slate-400">
					No account?{" "}
					<Link
						to="/sign-up"
						className="font-medium text-indigo-700 underline dark:text-indigo-300"
					>
						Create one
					</Link>
				</p>
			</div>
		</main>
	);
}
