import { providerDisplayName } from "@app/connections/result-codes";
import type { ChannelCardData } from "../../server/channels";

/**
 * Starts the platform sign-in again for one channel. A plain GET form to the start route, like the
 * connect panel: it works before the page has loaded. The server takes the profile and platform from the channel.
 */
export function ReconnectButton(props: {
	channel: ChannelCardData;
	className: string;
}) {
	const { channel } = props;
	return (
		<form
			method="get"
			action={`/connect/${channel.provider}/start`}
			className="inline"
		>
			<input type="hidden" name="intent" value="reconnect" />
			<input type="hidden" name="channel" value={channel.id} />
			<input type="hidden" name="hint" value={channel.handle} />
			<button
				type="submit"
				aria-label={`Reconnect ${providerDisplayName(channel.platform)} ${channel.handle}`}
				className={props.className}
			>
				Reconnect
			</button>
		</form>
	);
}
