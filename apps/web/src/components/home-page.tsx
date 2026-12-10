import { Link } from "@tanstack/react-router";

const ITEMS = [
	{
		title: "Connect your accounts",
		text: "Connect each account directly, or through your Buffer account.",
	},
	{
		title: "Schedule a video",
		text: "Add a caption and the settings for each platform.",
	},
	{
		title: "See how it does",
		text: "See views, likes, comments, shares and followers for each account.",
	},
] as const;

const buttonBase =
	"inline-flex items-center justify-center rounded-lg px-5 py-2.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2";

/** The signed-out home page. No sign-in form: the buttons go to the auth pages. */
export function HomePage() {
	return (
		<div>
			<h1 className="text-4xl font-semibold tracking-tight">
				Social Media Tool
			</h1>
			<p className="mt-4 text-lg leading-8 text-slate-700 dark:text-slate-300">
				Schedule your videos to LinkedIn, X, TikTok, Bluesky and YouTube from
				one place, and see how each post does.
			</p>
			<div className="mt-6 flex flex-wrap gap-3">
				<Link
					to="/sign-up"
					className={`${buttonBase} bg-indigo-600 text-white hover:bg-indigo-700`}
				>
					Sign up
				</Link>
				<Link
					to="/sign-in"
					className={`${buttonBase} border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800`}
				>
					Sign in
				</Link>
			</div>

			<section aria-labelledby="what-it-does" className="mt-12">
				<h2 id="what-it-does" className="text-xl font-semibold">
					What it does
				</h2>
				<ul className="mt-4 grid gap-4 sm:grid-cols-3">
					{ITEMS.map((item) => (
						<li
							key={item.title}
							className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
						>
							<h3 className="font-semibold">{item.title}</h3>
							<p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
								{item.text}
							</p>
						</li>
					))}
				</ul>
			</section>

			<section aria-labelledby="how-posting-works" className="mt-12">
				<h2 id="how-posting-works" className="text-xl font-semibold">
					How posting works
				</h2>
				<p className="mt-3 leading-7 text-slate-700 dark:text-slate-300">
					You choose the account, the video, the caption and the post settings.
					The tool posts only what you schedule, at the time you set.
				</p>
			</section>
		</div>
	);
}
