import { Link } from "@tanstack/react-router";
import type { SignInFieldErrors } from "../sign-in-input";

type SignInFormProps = {
	email: string;
	password: string;
	errors: SignInFieldErrors;
	formError: string | null;
	pending: boolean;
	/** Show the link to the reset page. False when the Worker has no mail transport. */
	resetEnabled: boolean;
	onEmailChange: (value: string) => void;
	onPasswordChange: (value: string) => void;
	onSubmit: () => void;
};

const inputClass =
	"mt-1 w-full rounded-lg border px-3 py-2 text-sm bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100";

function borderClass(error: string | undefined): string {
	return error
		? "border-red-600 dark:border-red-400"
		: "border-slate-300 dark:border-slate-700";
}

export function SignInForm(props: SignInFormProps) {
	const { errors } = props;
	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				props.onSubmit();
			}}
		>
			{props.formError ? (
				<div
					role="alert"
					className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200"
				>
					{props.formError}
				</div>
			) : null}
			<div className="mt-4">
				<label htmlFor="email" className="block text-sm font-medium">
					Email
				</label>
				<input
					id="email"
					name="email"
					type="email"
					autoComplete="email"
					value={props.email}
					onChange={(event) => props.onEmailChange(event.target.value)}
					aria-invalid={errors.email ? true : undefined}
					aria-describedby={errors.email ? "email-error" : undefined}
					className={`${inputClass} ${borderClass(errors.email)}`}
				/>
				{errors.email ? (
					<p
						id="email-error"
						className="mt-1 text-xs text-red-700 dark:text-red-300"
					>
						{errors.email}
					</p>
				) : null}
			</div>
			<div className="mt-4">
				<label htmlFor="password" className="block text-sm font-medium">
					Password
				</label>
				<input
					id="password"
					name="password"
					type="password"
					autoComplete="current-password"
					value={props.password}
					onChange={(event) => props.onPasswordChange(event.target.value)}
					aria-invalid={errors.password ? true : undefined}
					aria-describedby={errors.password ? "password-error" : undefined}
					className={`${inputClass} ${borderClass(errors.password)}`}
				/>
				{errors.password ? (
					<p
						id="password-error"
						className="mt-1 text-xs text-red-700 dark:text-red-300"
					>
						{errors.password}
					</p>
				) : null}
			</div>
			{props.resetEnabled ? (
				<div className="mt-2 text-right">
					<Link
						to="/forgot-password"
						className="text-sm text-indigo-700 underline dark:text-indigo-300"
					>
						Forgot password?
					</Link>
				</div>
			) : null}
			<button
				type="submit"
				disabled={props.pending}
				className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
			>
				{props.pending ? "Signing in..." : "Sign in"}
			</button>
		</form>
	);
}
