import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({ component: HomePage });

function HomePage() {
	return (
		<main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-4 px-4 py-12">
			<h1 className="text-3xl font-semibold tracking-tight">
				Social Media Tool
			</h1>
			<p className="text-slate-600 dark:text-slate-400">
				The web Worker is running. The Jobs Worker runs beside it.
			</p>
		</main>
	);
}
