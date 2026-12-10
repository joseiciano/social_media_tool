import { Link } from "@tanstack/react-router";

const linkClass =
	"underline underline-offset-2 hover:text-slate-900 dark:hover:text-slate-100";

/** Privacy Policy, Terms of Service and the contact email. On the home page, the legal pages and the auth pages. */
export function LegalFooter({ contactEmail }: { contactEmail: string }) {
	return (
		<footer className="border-t border-slate-200 px-4 py-6 text-sm text-slate-600 dark:border-slate-800 dark:text-slate-400">
			<div className="mx-auto flex max-w-3xl flex-wrap justify-center gap-x-6 gap-y-2">
				<Link to="/privacy" className={linkClass}>
					Privacy Policy
				</Link>
				<Link to="/terms" className={linkClass}>
					Terms of Service
				</Link>
				<a href={`mailto:${contactEmail}`} className={linkClass}>
					{contactEmail}
				</a>
			</div>
		</footer>
	);
}
