import { describeSignUpError } from "@app/auth";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../auth-client";
import { SignUpForm } from "../components/sign-up-form";
import { type SignUpFieldErrors, validateSignUp } from "../sign-up-input";

export const Route = createFileRoute("/sign-up")({ component: SignUpPage });

function SignUpPage() {
	const navigate = useNavigate();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [errors, setErrors] = useState<SignUpFieldErrors>({});
	const [formError, setFormError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);

	async function submit() {
		setFormError(null);
		const checked = validateSignUp({ email: email.trim(), password });
		if (!checked.ok) {
			setErrors(checked.errors);
			return;
		}
		setErrors({});
		setPending(true);
		try {
			const { error } = await authClient.signUp.email({
				email: checked.value.email,
				password: checked.value.password,
				name: checked.value.email,
			});
			if (error) {
				setFormError(describeSignUpError(error));
				return;
			}
			await navigate({ to: "/" });
		} catch {
			setFormError(describeSignUpError({}));
		} finally {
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
					<h1 className="text-xl font-semibold">Create your account</h1>
					<SignUpForm
						email={email}
						password={password}
						errors={errors}
						formError={formError}
						pending={pending}
						onEmailChange={setEmail}
						onPasswordChange={setPassword}
						onSubmit={submit}
					/>
				</div>
			</div>
		</main>
	);
}
