import type { ProviderId } from "@app/connections";
import {
	providerDisplayName,
	type ResultCode,
} from "@app/connections/result-codes";
import { useEffect, useState } from "react";

export type ResultState = {
	result: ResultCode | undefined;
	provider: ProviderId | undefined;
	/** The profile name for `already_connected`, looked up from the session workspace's profiles. */
	profileName: string | undefined;
	/** `reconnected` and `wrong_account`: the handle on the card, read from the workspace's own channel list. */
	channelHandle?: string | undefined;
	/** `wrong_account`: the handle the user signed in as. */
	signedInAs?: string | null | undefined;
};

export type PageMessage = { kind: "ok" | "error"; text: string };

export function describeResult(state: ResultState): PageMessage | null {
	const name = state.provider
		? providerDisplayName(state.provider)
		: "The platform";
	switch (state.result) {
		case undefined:
			return null;
		case "connected":
			return { kind: "ok", text: "Account connected." };
		case "cancelled":
			return {
				kind: "error",
				text: `${name} sign-in was cancelled. Nothing was connected.`,
			};
		case "already_connected":
			return {
				kind: "error",
				text: state.profileName
					? `This account is already connected in ${state.profileName}.`
					: "This account is already connected.",
			};
		case "not_configured":
			return { kind: "error", text: `${name} is not set up on this server.` };
		case "expired":
			return {
				kind: "error",
				text: "This sign-in link has expired or was already used. Start again.",
			};
		case "no_accounts":
			return { kind: "error", text: "No account could be connected." };
		case "choose_accounts":
			return null;
		case "reconnected":
			return {
				kind: "ok",
				text: state.channelHandle
					? `Reconnected ${name} ${state.channelHandle}.`
					: `Reconnected ${name}.`,
			};
		case "switched_to_api":
			return {
				kind: "ok",
				text: state.channelHandle
					? `${name} ${state.channelHandle} now posts through the ${name} API.`
					: `This account now posts through the ${name} API.`,
			};
		case "wrong_account": {
			const expected = state.channelHandle
				? `Sign in as ${state.channelHandle} to reconnect this account.`
				: "Sign in as the account on the card to reconnect it.";
			return {
				kind: "error",
				text: state.signedInAs
					? `You signed in as ${state.signedInAs}. ${expected}`
					: expected,
			};
		}
		case "invalid_request":
			return { kind: "error", text: "That connect request was not valid." };
		case "failed":
			return {
				kind: "error",
				text: `${name} sign-in did not finish. Nothing was connected.`,
			};
	}
}

/** The one live region for the Channels page messages. It is always in the page so screen readers hear changes. */
export function LiveMessage(props: { message: PageMessage | null }) {
	const kind = props.message?.kind;
	const text = props.message?.text;
	// The region renders empty first and fills after mount, so screen readers announce the text.
	const [message, setMessage] = useState<PageMessage | null>(null);
	useEffect(() => {
		setMessage(kind && text ? { kind, text } : null);
	}, [kind, text]);
	return (
		<div aria-live="polite" data-testid="connect-result">
			{message ? (
				<p
					className={`mb-4 rounded-md p-3 text-sm ${message.kind === "error" ? "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200" : "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"}`}
				>
					{message.text}
				</p>
			) : null}
		</div>
	);
}
