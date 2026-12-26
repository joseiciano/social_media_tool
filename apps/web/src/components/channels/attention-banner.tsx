import { providerDisplayName } from "@app/connections/result-codes";
import type { ChannelCardData } from "../../server/channels";
import { Icon } from "../icon";
import { ReconnectButton } from "./reconnect-button";
import { SignInExpiryDate } from "./sign-in-expiry-date";

/**
 * Lists the visible accounts whose sign-in needs attention, one line each with a Reconnect button:
 * a sign-in that ended, or one that ends within 7 days ("sign-in expires on <date>"). Nothing when there are none.
 */
export function AttentionBanner(props: { channels: ChannelCardData[] }) {
	const { channels } = props;
	if (channels.length === 0) return null;
	return (
		<section
			aria-label="Accounts that need attention"
			className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500 dark:bg-amber-950 dark:text-amber-100"
		>
			<div className="flex items-center gap-2">
				<Icon name="warn" className="h-4 w-4 shrink-0" />
				<strong>
					{channels.length === 1
						? "1 account needs attention."
						: `${channels.length} accounts need attention.`}
				</strong>
			</div>
			<ul className="mt-2 space-y-1">
				{channels.map((channel) => (
					<li key={channel.id}>
						{providerDisplayName(channel.platform)} {channel.handle}:{" "}
						{channel.status === "active" && channel.signInExpiresAt ? (
							<>
								sign-in expires on{" "}
								<SignInExpiryDate iso={channel.signInExpiresAt} />
							</>
						) : (
							(channel.statusReason ?? "sign-in expired")
						)}
						.{" "}
						<ReconnectButton
							channel={channel}
							className="font-medium underline hover:no-underline"
						/>
					</li>
				))}
			</ul>
		</section>
	);
}
