import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	HeadContent,
	Outlet,
	Scripts,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { getLegalInfo } from "../legal/legal-info";
import { THEME_SCRIPT } from "../lib/theme";
import appCss from "../styles.css?url";

export type RouterContext = { queryClient: QueryClient };

export const Route = createRootRouteWithContext<RouterContext>()({
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			{ title: "Social Media Tool" },
		],
		links: [{ rel: "stylesheet", href: appCss }],
		scripts: [{ children: THEME_SCRIPT }],
	}),
	loader: () => getLegalInfo(),
	staleTime: Number.POSITIVE_INFINITY,
	component: RootComponent,
});

function RootComponent() {
	const { queryClient } = Route.useRouteContext();
	return (
		<RootDocument>
			<QueryClientProvider client={queryClient}>
				<Outlet />
			</QueryClientProvider>
		</RootDocument>
	);
}

function RootDocument({ children }: { children: ReactNode }) {
	return (
		<html lang="en" suppressHydrationWarning>
			<head>
				<HeadContent />
			</head>
			<body className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100">
				{children}
				<Scripts />
			</body>
		</html>
	);
}
