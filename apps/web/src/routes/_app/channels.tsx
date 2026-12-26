import {
	ProviderIdSchema,
	providerDisplayName,
	ResultCode,
} from "@app/connections/result-codes";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { AccountPicker } from "../../components/channels/account-picker";
import { AttentionBanner } from "../../components/channels/attention-banner";
import {
	ChannelPanel,
	channelPanelTitle,
} from "../../components/channels/channel-panel";
import { ChannelsHeader } from "../../components/channels/channels-header";
import { ConnectPanel } from "../../components/channels/connect-panel";
import { NewProfileForm } from "../../components/channels/new-profile-form";
import { ProfileGroup } from "../../components/channels/profile-group";
import { SidePanel } from "../../components/channels/side-panel";
import {
	hasStagedChanges,
	type StagedChanges,
} from "../../components/channels/staged-changes";
import { EmptyState } from "../../components/empty-state";
import {
	describeResult,
	LiveMessage,
	type PageMessage,
} from "../../components/result-message";
import { listChannelsPage } from "../../server/channels";

const ChannelsSearch = z.object({
	result: ResultCode.optional().catch(undefined),
	provider: ProviderIdSchema.optional().catch(undefined),
	in: z.uuid().optional().catch(undefined),
	channel: z.uuid().optional().catch(undefined),
	choice: z.uuid().optional().catch(undefined),
	/** The channel whose side panel is open. */
	selected: z.uuid().optional().catch(undefined),
});

export const Route = createFileRoute("/_app/channels")({
	validateSearch: ChannelsSearch,
	loaderDeps: ({ search }) => ({
		profile: search.profile,
		choice: search.choice,
		wrongAccount: search.result === "wrong_account",
	}),
	loader: ({ deps }) =>
		listChannelsPage({
			data: {
				profile: deps.profile,
				choice: deps.choice,
				wrongAccount: deps.wrongAccount,
			},
		}),
	component: ChannelsPage,
});

const CHOICE_GONE: PageMessage = {
	kind: "error",
	text: "This list of accounts has expired or was already used. Connect again.",
};

function ChannelsPage() {
	const {
		channels,
		providers,
		buffer,
		choice,
		signedInAs,
		showQueuedPosts,
		switchPlatforms,
	} = Route.useLoaderData();
	const router = useRouter();
	const navigate = Route.useNavigate();
	const { profiles } = Route.useRouteContext();
	const search = Route.useSearch();
	const selected = profiles.find((profile) => profile.id === search.profile);
	const profileName = profiles.find(
		(profile) => profile.id === search.in,
	)?.name;
	const [panel, setPanel] = useState<{ profileId: string | undefined } | null>(
		null,
	);
	const [newProfileOpen, setNewProfileOpen] = useState(false);
	const [staged, setStaged] = useState<{
		channelId: string;
		changes: StagedChanges;
	} | null>(null);
	const [local, setLocal] = useState<PageMessage | null>(null);
	const newProfileButton = useRef<HTMLButtonElement | null>(null);
	const heading = useRef<HTMLHeadingElement | null>(null);
	const choiceGone = search.choice !== undefined && choice === null;
	const message =
		local ??
		(choiceGone ? CHOICE_GONE : null) ??
		describeResult({
			result: search.result,
			provider: search.provider,
			profileName,
			channelHandle: channels.find((channel) => channel.id === search.channel)
				?.handle,
			signedInAs,
		});
	const closePicker = () =>
		void navigate({
			search: (previous) => ({ ...previous, choice: undefined }),
			replace: true,
		});
	const selectedChannel = channels.find(
		(channel) => channel.id === search.selected,
	);
	const closeChannel = () => {
		setStaged(null);
		void navigate({
			search: (previous) => ({ ...previous, selected: undefined }),
			replace: true,
		});
	};
	useEffect(() => {
		if (staged && staged.channelId !== search.selected) setStaged(null);
	}, [staged, search.selected]);
	const stagedProfileKnown =
		staged?.changes.profileId === undefined ||
		profiles.some((profile) => profile.id === staged.changes.profileId);
	const stagedChannelId =
		staged &&
		staged.channelId === search.selected &&
		hasStagedChanges(staged.changes) &&
		stagedProfileKnown
			? staged.channelId
			: undefined;
	const groups = (selected ? [selected] : profiles).map((profile) => ({
		profile,
		channels: channels.filter((channel) => channel.profileId === profile.id),
	}));
	// With only the first profile and nothing connected, the page shows the empty state; a second profile shows groups.
	const noChannels = !selected && channels.length === 0 && profiles.length <= 1;
	const defaultProfileId = selected?.id ?? profiles[0]?.id;
	const attention = channels.filter(
		(channel) => channel.status !== "active" || channel.signInExpiresAt,
	);

	return (
		<>
			<ChannelsHeader
				buffer={buffer}
				newProfileOpen={newProfileOpen}
				newProfileRef={newProfileButton}
				headingRef={heading}
				onNewProfile={() => setNewProfileOpen((value) => !value)}
				onConnect={() => setPanel({ profileId: defaultProfileId })}
			/>
			{newProfileOpen ? (
				<NewProfileForm
					onClose={() => {
						setNewProfileOpen(false);
						newProfileButton.current?.focus();
					}}
					onMessage={setLocal}
				/>
			) : null}
			<LiveMessage message={message} />
			<AttentionBanner channels={attention} />
			{noChannels ? (
				<EmptyState
					icon="channels"
					title="No channels yet"
					description="Connect your LinkedIn, X, TikTok, Bluesky and YouTube accounts and group them into profiles. Then you can post to all of them from one place."
				/>
			) : (
				groups.map((group) => (
					<ProfileGroup
						key={group.profile.id}
						profile={group.profile}
						channels={group.channels}
						stagedChannelId={stagedChannelId}
						onConnect={() => setPanel({ profileId: group.profile.id })}
						onSelect={(channel) =>
							void navigate({
								search: (previous) => ({ ...previous, selected: channel.id }),
							})
						}
					/>
				))
			)}
			<SidePanel
				open={selectedChannel !== undefined}
				title={selectedChannel ? channelPanelTitle(selectedChannel) : ""}
				onClose={closeChannel}
			>
				{selectedChannel ? (
					<ChannelPanel
						key={selectedChannel.id}
						channel={selectedChannel}
						showQueuedPosts={showQueuedPosts}
						buffer={buffer}
						switchable={switchPlatforms.includes(selectedChannel.platform)}
						profiles={profiles}
						channelCount={(profileId) =>
							channels.filter((c) => c.profileId === profileId).length
						}
						staged={
							staged?.channelId === selectedChannel.id ? staged.changes : {}
						}
						onStage={(changes) =>
							setStaged({ channelId: selectedChannel.id, changes })
						}
						onSaved={async (saved, applied) => {
							const target = profiles.find((p) => p.id === applied.profileId);
							const account = `${providerDisplayName(saved.platform)} ${saved.handle}`;
							const parts = [
								applied.publishVia === "buffer"
									? `${account} now posts through Buffer.`
									: null,
								target ? `Moved ${account} to ${target.name}.` : null,
							].filter((part) => part !== null);
							setLocal({
								kind: "ok",
								text: parts.length > 0 ? parts.join(" ") : "Changes saved.",
							});
							setStaged(null);
							await router.invalidate();
						}}
						onDisconnected={async (gone) => {
							setLocal({
								kind: "ok",
								text: `Disconnected ${providerDisplayName(gone.platform)} ${gone.handle}.`,
							});
							closeChannel();
							await router.invalidate();
							requestAnimationFrame(() => heading.current?.focus());
						}}
					/>
				) : null}
			</SidePanel>
			<SidePanel
				open={panel !== null}
				title="Connect an account"
				onClose={() => setPanel(null)}
			>
				<ConnectPanel
					profiles={profiles}
					providers={providers}
					buffer={buffer}
					defaultProfileId={panel?.profileId}
				/>
			</SidePanel>
			<SidePanel
				open={choice !== null}
				title="Choose accounts to add"
				onClose={closePicker}
			>
				{choice ? (
					<AccountPicker
						key={choice.id}
						picker={choice}
						onCancel={closePicker}
						onNext={(next) =>
							void navigate({
								search: (previous) => ({ ...previous, choice: next }),
								replace: true,
							})
						}
						onDone={(done) => {
							setLocal(done);
							closePicker();
						}}
					/>
				) : null}
			</SidePanel>
		</>
	);
}
