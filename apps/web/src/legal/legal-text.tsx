import type { ReactNode } from "react";

export type LegalSectionHeading = { id: string; heading: string };

const linkClass =
	"text-indigo-700 underline underline-offset-2 hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200";

/** A link to another site. */
export function ExternalLink(props: { href: string; children: ReactNode }) {
	return (
		<a
			href={props.href}
			className={linkClass}
			target="_blank"
			rel="noopener noreferrer"
		>
			{props.children}
		</a>
	);
}

/** A link to another page of this site. */
export function PageLink(props: { href: string; children: ReactNode }) {
	return (
		<a href={props.href} className={linkClass}>
			{props.children}
		</a>
	);
}

export function MailLink({ email }: { email: string }) {
	return (
		<a href={`mailto:${email}`} className={linkClass}>
			{email}
		</a>
	);
}

/** The title block and the sections of one legal page. */
export function LegalDocument(props: {
	title: string;
	effectiveDate: string;
	children: ReactNode;
}) {
	return (
		<article>
			<h1 className="text-3xl font-semibold">{props.title}</h1>
			<p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
				Effective {props.effectiveDate}
			</p>
			{props.children}
		</article>
	);
}

export function LegalSection(props: {
	section: LegalSectionHeading;
	number: number;
	children: ReactNode;
}) {
	return (
		<section aria-labelledby={props.section.id} className="mt-8">
			<h2 id={props.section.id} className="text-xl font-semibold">
				{props.number}. {props.section.heading}
			</h2>
			<div className="mt-3 space-y-3 text-base leading-7 text-slate-800 dark:text-slate-200">
				{props.children}
			</div>
		</section>
	);
}

export function Bullets({ children }: { children: ReactNode }) {
	return <ul className="list-disc space-y-2 pl-6">{children}</ul>;
}
