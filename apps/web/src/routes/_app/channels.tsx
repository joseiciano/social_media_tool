import { ProviderIdSchema, ResultCode } from "@app/connections/result-codes";
import { createFileRoute } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { z } from "zod";
import { AccountPicker } from "../../components/channels/account-picker";
import { ChannelsHeader } from "../../components/channels/channels-header";
import { ConnectPanel } from "../../components/channels/connect-panel";
import { NewProfileForm } from "../../components/channels/new-profile-form";
import { ProfileGroup } from "../../components/channels/profile-group";
import { SidePanel } from "../../components/channels/side-panel";
import { EmptyState } from "../../components/empty-state";
import { Icon } from "../../components/icon";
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
	choice: z.uuid().optional().catch(undefined),
});

export const Route = createFileRoute("/_app/channels")({
	validateSearch: ChannelsSearch,
	loaderDeps: ({ search }) => ({
		profile: search.profile,
		choice: search.choice,
	}),
	loader: ({ deps }) =>
		listChannelsPage({
			data: { profile: deps.profile, choice: deps.choice },
		}),
	component: ChannelsPage,
});

const CHOICE_GONE: PageMessage = {
	kind: "error",
	text: "This list of accounts has expired or was already used. Connect again.",
};

function ChannelsPage() {
	const { channels, providers, buffer, choice } = Route.useLoaderData();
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
	const [local, setLocal] = useState<PageMessage | null>(null);
	const newProfileButton = useRef<HTMLButtonElement | null>(null);
	const choiceGone = search.choice !== undefined && choice === null;
	const message =
		local ??
		(choiceGone ? CHOICE_GONE : null) ??
		describeResult({
			result: search.result,
			provider: search.provider,
			profileName,
		});
	const closePicker = () =>
		void navigate({
			search: (previous) => ({ ...previous, choice: undefined }),
			replace: true,
		});
	const groups = (selected ? [selected] : profiles).map((profile) => ({
		profile,
		channels: channels.filter((channel) => channel.profileId === profile.id),
	}));
	// With only the first profile and nothing connected, the page shows the empty state; a second profile shows groups.
	const noChannels = !selected && channels.length === 0 && profiles.length <= 1;
	const defaultProfileId = selected?.id ?? profiles[0]?.id;
	const attention = channels.filter((channel) => channel.status !== "active");

	return (
		<>
			<ChannelsHeader
				buffer={buffer}
				newProfileOpen={newProfileOpen}
				newProfileRef={newProfileButton}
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
			{attention.length > 0 ? (
				<div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500 dark:bg-amber-950 dark:text-amber-100">
					<Icon name="warn" className="h-4 w-4 shrink-0" />
					<strong>
						{attention.length === 1
							? "1 account needs attention."
							: `${attention.length} accounts need attention.`}
					</strong>
					{attention.map((channel) => (
						<span key={channel.id}>
							{channel.handle}: {channel.statusReason ?? "sign-in expired"}.
						</span>
					))}
				</div>
			) : null}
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
						onConnect={() => setPanel({ profileId: group.profile.id })}
					/>
				))
			)}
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
						picker={choice}
						onCancel={closePicker}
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
