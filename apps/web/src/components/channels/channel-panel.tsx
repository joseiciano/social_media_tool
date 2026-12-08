import { providerDisplayName } from "@app/connections/result-codes";
import type { Profile } from "@app/workspace";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { BufferUsage, ChannelCardData } from "../../server/channels";
import {
	disconnectChannel,
	getBufferChannels,
	updateChannel,
} from "../../server/channels";
import { Icon } from "../icon";
import { DisconnectConfirmation } from "./disconnect-confirmation";
import { PlatformBadge } from "./platform-badge";
import { ProfileSection } from "./profile-section";
import {
	type BufferMatchState,
	PublishWithSection,
} from "./publish-with-section";
import { ReconnectButton } from "./reconnect-button";
import { ReviewBox } from "./review-box";
import {
	hasStagedChanges,
	reviewLines,
	type StagedChanges,
	switchToApiHref,
} from "./staged-changes";

/** The panel title: the platform and the account. */
export function channelPanelTitle(channel: ChannelCardData): string {
	return `${providerDisplayName(channel.platform)} ${channel.handle}`;
}

/** Status, queued posts and last sync of one channel, a reconnect alert when needed, and Disconnect. */
export function ChannelPanel(props: {
	channel: ChannelCardData;
	showQueuedPosts: boolean;
	/** "Buffer: N of M channels used", or null while the plan limit is unknown. */
	buffer: BufferUsage | null;
	/** True when this platform can switch between its API and Buffer. */
	switchable: boolean;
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
	const [picked, setPicked] = useState<"api" | "buffer" | undefined>(undefined);
	const [match, setMatch] = useState<BufferMatchState>({ kind: "idle" });
	const lookup = useRef(0);
	// Coming back from the sign-in with the back button restores the page from cache: Save must work again.
	useEffect(() => {
		const reset = (event: PageTransitionEvent) => {
			if (event.persisted) setSaving(false);
		};
		window.addEventListener("pageshow", reset);
		return () => window.removeEventListener("pageshow", reset);
	}, []);
	const platformName = providerDisplayName(channel.platform);
	const chosenMethod = picked ?? channel.publishVia;
	const from = props.profiles.find((p) => p.id === channel.profileId);
	const lines = reviewLines({
		staged: props.staged,
		fromProfileName: from?.name ?? "",
		toProfileName: props.profiles.find((p) => p.id === props.staged.profileId)
			?.name,
		queuedPosts: channel.queuedPosts,
		showQueuedPosts: props.showQueuedPosts,
		currentVia: channel.publishVia,
		platformName,
	});

	function stageMethod(
		method: "api" | "buffer" | undefined,
		bufferChannelId?: string,
	) {
		const { profileId } = props.staged;
		props.onStage({
			...(profileId !== undefined ? { profileId } : {}),
			...(method ? { publishVia: method } : {}),
			...(method === "buffer" && bufferChannelId ? { bufferChannelId } : {}),
		});
	}

	async function chooseMethod(method: "api" | "buffer") {
		setSaveError(null);
		lookup.current += 1;
		const mine = lookup.current;
		if (method === channel.publishVia) {
			setPicked(undefined);
			setMatch({ kind: "idle" });
			stageMethod(undefined);
			return;
		}
		setPicked(method);
		if (method === "api") {
			setMatch({ kind: "idle" });
			stageMethod("api");
			return;
		}
		stageMethod(undefined);
		setMatch({ kind: "loading" });
		const found = await getBufferChannels({
			data: { platform: channel.platform, channelId: channel.id },
		}).then(
			(value) => ({ ok: true as const, value }),
			() => ({ ok: false as const }),
		);
		if (mine !== lookup.current) return;
		if (!found.ok) {
			setMatch({ kind: "error" });
			return;
		}
		const options = found.value?.channels ?? [];
		if (options.length === 0) {
			setMatch({ kind: "none" });
			return;
		}
		setMatch({ kind: "found", options });
		const [only] = options;
		if (options.length === 1 && only)
			stageMethod("buffer", only.vendorChannelId);
	}

	async function save() {
		setSaveError(null);
		setSaving(true);
		if (props.staged.publishVia === "api") {
			// Buffer to API needs the platform sign-in first; the change applies when it returns.
			window.location.assign(
				switchToApiHref({
					platform: channel.platform,
					channelId: channel.id,
					handle: channel.handle,
					profileId: props.staged.profileId,
				}),
			);
			return;
		}
		const failure = await updateChannel({
			data: {
				channelId: channel.id,
				profileId: props.staged.profileId,
				publishVia: props.staged.publishVia,
				bufferChannelId: props.staged.bufferChannelId,
			},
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
			<PublishWithSection
				platformName={platformName}
				handle={channel.handle}
				current={channel.publishVia}
				chosen={chosenMethod}
				switchable={props.switchable}
				buffer={props.buffer}
				match={match}
				chosenBufferChannelId={props.staged.bufferChannelId}
				onChoose={(method) => void chooseMethod(method)}
				onChooseBufferChannel={(id) => stageMethod("buffer", id)}
			/>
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
						lookup.current += 1;
						setPicked(undefined);
						setMatch({ kind: "idle" });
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
	if (code === "BUFFER_LIMIT_REACHED") {
		return "Buffer is not available: all Buffer channels are in use. Discard the changes.";
	}
	if (code === "BUFFER_CHANNEL_NOT_FOUND") {
		return "This account is not in your Buffer channels. Connect it to Buffer first, then come back.";
	}
	if (code === "PUBLISH_METHOD_CHANGE_REFUSED") {
		return "To change how this account posts, disconnect it and connect it again.";
	}
	if (code === "CHANNEL_PROFILE_NOT_FOUND") {
		return "That profile no longer exists. Discard the changes and choose again.";
	}
	return "The changes could not be saved. Try again.";
}
