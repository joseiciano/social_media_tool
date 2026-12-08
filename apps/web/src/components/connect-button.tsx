import type { ConnectableProvider } from "../server/channels";

const BUTTON =
	"inline-flex items-center rounded-md px-4 py-2 text-sm font-medium";

/**
 * "Connect account": a plain link, because the browser must follow the redirects to the platform.
 * With no platform set up on this server it is a disabled button with the reason next to it.
 */
export function ConnectButton(props: {
	providers: ConnectableProvider[];
	profileId: string | undefined;
}) {
	const provider = props.providers.find((entry) => entry.configured);
	const platform = provider?.platforms[0];
	if (!provider || !platform || !props.profileId) {
		return (
			<div>
				<button
					type="button"
					disabled
					aria-describedby="connect-unavailable"
					className={`${BUTTON} cursor-not-allowed bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400`}
				>
					Connect account
				</button>
				<p
					id="connect-unavailable"
					className="mt-1 text-xs text-slate-600 dark:text-slate-400"
				>
					No platform is set up on this server.
				</p>
			</div>
		);
	}
	const href = `/connect/${provider.id}/start?${new URLSearchParams({
		intent: "connect",
		profile: props.profileId,
		platform,
	}).toString()}`;
	return (
		<a
			href={href}
			className={`${BUTTON} bg-indigo-600 text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600`}
		>
			Connect account
		</a>
	);
}
