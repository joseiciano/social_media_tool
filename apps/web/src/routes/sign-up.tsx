import { describeSignUpError } from "@app/auth";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { authClient } from "../auth-client";
import { AuthCard } from "../components/auth-card";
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
		<AuthCard title="Create your account">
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
		</AuthCard>
	);
}
