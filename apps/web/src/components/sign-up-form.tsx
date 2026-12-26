import type { SignUpFieldErrors } from "../sign-up-input";

type SignUpFormProps = {
	email: string;
	password: string;
	errors: SignUpFieldErrors;
	formError: string | null;
	pending: boolean;
	onEmailChange: (value: string) => void;
	onPasswordChange: (value: string) => void;
	onSubmit: () => void;
};

const inputClass =
	"mt-1 w-full rounded-lg border px-3 py-2 text-sm bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100";

const linkClass =
	"text-indigo-700 underline underline-offset-2 hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200";

export function SignUpForm(props: SignUpFormProps) {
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
					className={`${inputClass} ${errors.email ? "border-red-600 dark:border-red-400" : "border-slate-300 dark:border-slate-700"}`}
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
					autoComplete="new-password"
					value={props.password}
					onChange={(event) => props.onPasswordChange(event.target.value)}
					aria-invalid={errors.password ? true : undefined}
					aria-describedby={
						errors.password ? "password-error" : "password-hint"
					}
					className={`${inputClass} ${errors.password ? "border-red-600 dark:border-red-400" : "border-slate-300 dark:border-slate-700"}`}
				/>
				{errors.password ? (
					<p
						id="password-error"
						className="mt-1 text-xs text-red-700 dark:text-red-300"
					>
						{errors.password}
					</p>
				) : (
					<p
						id="password-hint"
						className="mt-1 text-xs text-slate-600 dark:text-slate-400"
					>
						At least 12 characters.
					</p>
				)}
			</div>
			<p className="mt-6 text-sm text-slate-700 dark:text-slate-300">
				By signing up, you agree to the{" "}
				<a
					href="/terms"
					target="_blank"
					rel="noopener noreferrer"
					className={linkClass}
				>
					Terms of Service
					<span className="sr-only"> (opens in a new tab)</span>
				</a>{" "}
				and the{" "}
				<a
					href="/privacy"
					target="_blank"
					rel="noopener noreferrer"
					className={linkClass}
				>
					Privacy Policy
					<span className="sr-only"> (opens in a new tab)</span>
				</a>
				.
			</p>
			<button
				type="submit"
				disabled={props.pending}
				className="mt-3 inline-flex w-full items-center justify-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
			>
				{props.pending ? "Creating account..." : "Create account"}
			</button>
		</form>
	);
}
