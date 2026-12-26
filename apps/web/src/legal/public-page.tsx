import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ThemeSwitch } from "../components/theme-switch";
import { LegalFooter } from "./legal-footer";

/** The frame of a public page: header with the product name and the theme switch, the content, the footer. */
export function PublicPage(props: {
	contactEmail: string;
	children: ReactNode;
}) {
	return (
		<div className="flex min-h-screen flex-col">
			<header className="mx-auto flex w-full max-w-3xl items-center justify-between px-4 py-4">
				<Link to="/" className="flex items-center gap-2 font-semibold">
					<span
						aria-hidden="true"
						className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-600 text-sm text-white"
					>
						S
					</span>
					<span>Social Media Tool</span>
				</Link>
				<ThemeSwitch />
			</header>
			<main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">
				{props.children}
			</main>
			<LegalFooter contactEmail={props.contactEmail} />
		</div>
	);
}
