import {
	createFileRoute,
	Outlet,
	redirect,
	useRouterState,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AccountMenu } from "../components/account-menu";
import { ComposerDialog } from "../components/composer/composer-dialog";
import { Icon } from "../components/icon";
import { Logo } from "../components/logo";
import { NewPostLink } from "../components/new-post-link";
import { ProfileList } from "../components/profile-list";
import { Sidebar } from "../components/sidebar";
import { ALL_PROFILES, ProfileSearch } from "../lib/search-schema";
import { requireSignedIn } from "../route-guard";
import { listProfiles } from "../server/profiles";

const SIDEBAR_ID = "sidebar";

export const Route = createFileRoute("/_app")({
	validateSearch: ProfileSearch,
	beforeLoad: async ({ location, search }) => {
		const session = await requireSignedIn(location);
		const profiles = await listProfiles();
		if (
			search.profile !== undefined &&
			search.profile !== ALL_PROFILES &&
			!profiles.some((profile) => profile.id === search.profile)
		) {
			throw redirect({
				to: location.pathname,
				search: (prev: Record<string, unknown>) => ({
					...prev,
					profile: undefined,
				}),
				replace: true,
			});
		}
		return { ...session, profiles };
	},
	component: AppShell,
});

function AppShell() {
	const { email, profiles } = Route.useRouteContext();
	const profile = Route.useSearch({ select: (s) => s.profile ?? ALL_PROFILES });
	const composing = Route.useSearch({ select: (s) => s.compose === true });
	const navigate = Route.useNavigate();
	const hasAccounts = profiles.some((p) => p.accountCount > 0);
	const [menuOpen, setMenuOpen] = useState(false);
	const menuButtonRef = useRef<HTMLButtonElement>(null);
	const mainRef = useRef<HTMLElement>(null);
	const lastPathname = useRef<string | null>(null);
	const pathname = useRouterState({ select: (s) => s.location.pathname });

	// A link click inside the open phone panel closes it; focus goes to the page, not <body>.
	useEffect(() => {
		if (lastPathname.current === null || lastPathname.current === pathname) {
			lastPathname.current = pathname;
			return;
		}
		lastPathname.current = pathname;
		if (menuOpen) {
			setMenuOpen(false);
			mainRef.current?.focus();
		}
	}, [pathname, menuOpen]);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the phone menu
		<div
			className="min-h-dvh bg-slate-50 text-slate-900 md:flex dark:bg-slate-950 dark:text-slate-100"
			onKeyDown={(event) => {
				if (event.key === "Escape" && menuOpen) {
					setMenuOpen(false);
					menuButtonRef.current?.focus();
				}
			}}
		>
			<a
				href="#content"
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-slate-900 focus:shadow-lg dark:focus:bg-slate-900 dark:focus:text-slate-100"
			>
				Skip to content
			</a>
			<header className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4 md:hidden dark:border-slate-800 dark:bg-slate-900">
				<Logo />
				<button
					ref={menuButtonRef}
					type="button"
					aria-expanded={menuOpen}
					aria-controls={SIDEBAR_ID}
					onClick={() => setMenuOpen((value) => !value)}
					className="rounded-md p-2 hover:bg-slate-100 dark:hover:bg-slate-800"
				>
					<Icon name={menuOpen ? "close" : "menu"} />
					<span className="sr-only">Menu</span>
				</button>
			</header>
			<Sidebar
				id={SIDEBAR_ID}
				open={menuOpen}
				profile={profile}
				primaryAction={
					hasAccounts ? (
						<NewPostLink
							onOpen={() => setMenuOpen(false)}
							className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-700 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
						/>
					) : null
				}
				profiles={
					profiles.length > 0 ? (
						<ProfileList profiles={profiles} selected={profile} />
					) : null
				}
				account={<AccountMenu email={email} profile={profile} />}
			/>
			<main
				ref={mainRef}
				id="content"
				tabIndex={-1}
				className="min-w-0 flex-1 px-4 py-6 focus:outline-none md:px-8"
			>
				<Outlet />
			</main>
			{hasAccounts ? (
				<ComposerDialog
					open={composing}
					initialProfile={profile === ALL_PROFILES ? undefined : profile}
					onClose={() =>
						void navigate({
							search: (prev: Record<string, unknown>) => ({
								...prev,
								compose: undefined,
							}),
						})
					}
					onScheduled={(count, profileId) =>
						void navigate({
							to: "/queue",
							search: { profile: profileId, scheduled: count },
						})
					}
				/>
			) : null}
		</div>
	);
}
