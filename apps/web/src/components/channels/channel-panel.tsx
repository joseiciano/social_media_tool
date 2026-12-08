import { providerDisplayName } from "@app/connections/result-codes";
import type { Profile } from "@app/workspace";
import { useRef, useState } from "react";
import { z } from "zod";
import type { ChannelCardData } from "../../server/channels";
import { disconnectChannel, updateChannel } from "../../server/channels";
import { Icon } from "../icon";
import { DisconnectConfirmation } from "./disconnect-confirmation";
import { PlatformBadge } from "./platform-badge";
import { ProfileSection } from "./profile-section";
import { ReconnectButton } from "./reconnect-button";
import { ReviewBox } from "./review-box";
import {
	hasStagedChanges,
	reviewLines,
	type StagedChanges,
} from "./staged-changes";

/** The panel title: the platform and the account. */
export function channelPanelTitle(channel: ChannelCardData): string {
	return `${providerDisplayName(channel.platform)} ${channel.handle}`;
}

/** Status, queued posts and last sync of one channel, a reconnect alert when needed, and Disconnect. */
export function ChannelPanel(props: {
	channel: ChannelCardData;
	showQueuedPosts: boolean;
	profiles: Profile[];
	/** Accounts in each profile, for the move list. */
	channelCount: (profileId: string) => number;
	/** The changes staged for this channel. Kept by the page so the card can show its border. */
	staged: StagedChanges;
	onStage: (staged: StagedChanges) => void;
	/** Runs after Save applied the staged changes and the page data is refreshed. */
	onSaved: (channel: ChannelCardData, staged: StagedChanges) => Promise<void>;
	/** Runs after the channel is removed and the page data is refreshed. */
	onDisconnected: (channel: ChannelCardData) => Promise<void>;
}) {
	const { channel } = props;
	const [confirming, setConfirming] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const trigger = useRef<HTMLButtonElement | null>(null);
	const connected = channel.status === "active";
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const from = props.profiles.find((p) => p.id === channel.profileId);
	const lines = reviewLines({
		staged: props.staged,
		fromProfileName: from?.name ?? "",
		toProfileName: props.profiles.find((p) => p.id === props.staged.profileId)
			?.name,
		queuedPosts: channel.queuedPosts,
		showQueuedPosts: props.showQueuedPosts,
	});

	async function save() {
		setSaveError(null);
		setSaving(true);
		const failure = await updateChannel({
			data: { channelId: channel.id, profileId: props.staged.profileId },
		}).then(
			() => null,
			(reason: unknown) => reason,
		);
		if (failure === null) {
			await props.onSaved(channel, props.staged);
			setSaving(false);
			return;
		}
		setSaveError(await saveFailure(failure));
		setSaving(false);
	}

	async function confirm() {
		setError(null);
		setPending(true);
		const failure = await disconnectChannel({
			data: { channelId: channel.id },
		}).then(
			() => null,
			(reason: unknown) => reason,
		);
		if (failure === null) {
			await props.onDisconnected(channel);
			return;
		}
		setError(await disconnectFailure(failure));
		setPending(false);
	}

	return (
		<div>
			<div className="flex items-center gap-3">
				<PlatformBadge platform={channel.platform} />
				<p className="text-sm text-slate-600 dark:text-slate-400">
					{channel.publishVia === "buffer"
						? "Publishes through Buffer"
						: "Publishes through the platform's API"}
				</p>
			</div>
			{connected ? null : (
				<div
					role="alert"
					className="mt-4 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-500 dark:bg-amber-950 dark:text-amber-50"
				>
					<p className="flex items-center gap-2 font-medium">
						<Icon name="warn" className="h-4 w-4 shrink-0" />
						Sign-in needed
					</p>
					<p className="mt-1">
						{channel.statusReason
							? `${capitalize(channel.statusReason)}. `
							: null}
						Posts to this account wait until you sign in again.
					</p>
					<div className="mt-3">
						<ReconnectButton
							channel={channel}
							className="rounded-md border border-amber-500 bg-white px-3 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 dark:bg-amber-900 dark:text-amber-50 dark:hover:bg-amber-800"
						/>
					</div>
				</div>
			)}
			<dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
				<StatusBox label="Status">
					{connected ? "Connected" : "Reconnect needed"}
				</StatusBox>
				<StatusBox label="Queued posts">
					{props.showQueuedPosts ? String(channel.queuedPosts) : "Not tracked"}
				</StatusBox>
				<StatusBox label="Last sync">{channel.lastSync}</StatusBox>
			</dl>
			<ProfileSection
				profiles={props.profiles}
				currentProfileId={channel.profileId}
				stagedProfileId={props.staged.profileId}
				channelCount={props.channelCount}
				onStage={(profileId) => {
					setSaveError(null);
					props.onStage({ ...props.staged, profileId });
				}}
			/>
			{hasStagedChanges(props.staged) ? (
				<ReviewBox
					lines={lines}
					pending={saving}
					error={saveError}
					onSave={() => void save()}
					onDiscard={() => {
						setSaveError(null);
						props.onStage({});
					}}
				/>
			) : null}
			<div className="mt-8 border-t border-slate-200 pt-4 dark:border-slate-700">
				{confirming ? (
					<DisconnectConfirmation
						channel={channel}
						showQueuedPosts={props.showQueuedPosts}
						pending={pending}
						error={error}
						onConfirm={() => void confirm()}
						onCancel={() => {
							setConfirming(false);
							setError(null);
							requestAnimationFrame(() => trigger.current?.focus());
						}}
					/>
				) : (
					<button
						ref={trigger}
						type="button"
						onClick={() => setConfirming(true)}
						className="rounded-md text-sm text-red-700 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 dark:text-red-300"
					>
						Disconnect this account
					</button>
				)}
			</div>
		</div>
	);
}

function StatusBox(props: { label: string; children: string }) {
	return (
		<div className="rounded-md bg-slate-100 p-3 dark:bg-slate-800">
			<dt className="text-xs text-slate-600 dark:text-slate-400">
				{props.label}
			</dt>
			<dd className="mt-0.5 font-semibold">{props.children}</dd>
		</div>
	);
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

const ErrorBody = z.object({ error: z.object({ code: z.string() }) });

async function errorCode(failure: unknown): Promise<string | null> {
	try {
		const raw =
			failure instanceof Response
				? await failure.json()
				: failure instanceof Error
					? JSON.parse(failure.message)
					: null;
		const parsed = ErrorBody.safeParse(raw);
		return parsed.success ? parsed.data.error.code : null;
	} catch {
		return null;
	}
}

async function disconnectFailure(failure: unknown): Promise<string> {
	if ((await errorCode(failure)) === "CHANNEL_NOT_FOUND") {
		return "This account is already disconnected. Close this panel.";
	}
	return "The account could not be disconnected. Try again.";
}

async function saveFailure(failure: unknown): Promise<string> {
	const code = await errorCode(failure);
	if (code === "CHANNEL_NOT_FOUND") {
		return "This account is already disconnected. Close this panel.";
	}
	if (code === "CHANNEL_PROFILE_NOT_FOUND") {
		return "That profile no longer exists. Discard the changes and choose again.";
	}
	return "The changes could not be saved. Try again.";
}
