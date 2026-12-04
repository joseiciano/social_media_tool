import { Notice } from "./notice";

type ResetPasswordFormProps = {
	password: string;
	error: string | undefined;
	formError: string | null;
	pending: boolean;
	onPasswordChange: (value: string) => void;
	onSubmit: () => void;
};

export function ResetPasswordForm(props: ResetPasswordFormProps) {
	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				props.onSubmit();
			}}
		>
			{props.formError ? <Notice kind="error">{props.formError}</Notice> : null}
			<div className="mt-4">
				<label htmlFor="password" className="block text-sm font-medium">
					New password
				</label>
				<input
					id="password"
					name="password"
					type="password"
					autoComplete="new-password"
					value={props.password}
					onChange={(event) => props.onPasswordChange(event.target.value)}
					aria-invalid={props.error ? true : undefined}
					aria-describedby={props.error ? "password-error" : "password-hint"}
					className={`mt-1 w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 dark:bg-slate-900 dark:text-slate-100 ${props.error ? "border-red-600 dark:border-red-400" : "border-slate-300 dark:border-slate-700"}`}
				/>
				{props.error ? (
					<p
						id="password-error"
						className="mt-1 text-xs text-red-700 dark:text-red-300"
					>
						{props.error}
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
			<button
				type="submit"
				disabled={props.pending}
				className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
			>
				{props.pending ? "Saving..." : "Set new password"}
			</button>
		</form>
	);
}
