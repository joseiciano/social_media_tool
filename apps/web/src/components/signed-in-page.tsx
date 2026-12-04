import type { ReactNode } from "react";
import { authClient } from "../auth-client";

/** Minimal placeholder frame for protected pages. Ticket 12 replaces it with the shell. */
export function SignedInPage(props: {
	title: string;
	email: string;
	children?: ReactNode;
}) {
	async function signOut() {
		await authClient.signOut();
		window.location.assign("/sign-in");
	}
	return (
		<main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-4 px-4 py-12">
			<h1 className="text-3xl font-semibold tracking-tight">{props.title}</h1>
			<p>
				Signed in as <strong>{props.email}</strong>.
			</p>
			{props.children}
			<div>
				<button
					type="button"
					onClick={signOut}
					className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:border-slate-700 dark:hover:bg-slate-800"
				>
					Sign out
				</button>
			</div>
		</main>
	);
}
