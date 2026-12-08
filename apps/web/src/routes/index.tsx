import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { getSignedInEmail } from "../auth-handler";

const loadSignedInEmail = createServerFn({ method: "GET" }).handler(() =>
	getSignedInEmail(getRequest()),
);

export const Route = createFileRoute("/")({
	loader: () => loadSignedInEmail(),
	component: HomePage,
});

function HomePage() {
	const email = Route.useLoaderData();
	return (
		<main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-4 px-4 py-12">
			<h1 className="text-3xl font-semibold tracking-tight">
				Social Media Tool
			</h1>
			<p className="text-slate-600 dark:text-slate-400">
				The web Worker is running. The Jobs Worker runs beside it.
			</p>
			{email ? (
				<p>
					Signed in as <strong>{email}</strong>.
				</p>
			) : (
				<p>
					<Link
						to="/sign-up"
						className="font-medium text-indigo-700 underline dark:text-indigo-300"
					>
						Create an account
					</Link>
				</p>
			)}
		</main>
	);
}
