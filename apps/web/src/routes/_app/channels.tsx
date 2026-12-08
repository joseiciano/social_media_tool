import { ProviderIdSchema, ResultCode } from "@app/connections/result-codes";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { ChannelCard } from "../../components/channel-card";
import { ConnectButton } from "../../components/connect-button";
import { EmptyState } from "../../components/empty-state";
import { ResultMessage } from "../../components/result-message";
import { listChannelsPage } from "../../server/channels";

const ChannelsSearch = z.object({
	result: ResultCode.optional().catch(undefined),
	provider: ProviderIdSchema.optional().catch(undefined),
	in: z.uuid().optional().catch(undefined),
});

export const Route = createFileRoute("/_app/channels")({
	validateSearch: ChannelsSearch,
	loaderDeps: ({ search }) => ({ profile: search.profile }),
	loader: ({ deps }) => listChannelsPage({ data: { profile: deps.profile } }),
	component: ChannelsPage,
});

function ChannelsPage() {
	const { channels, providers } = Route.useLoaderData();
	const { profiles } = Route.useRouteContext();
	const search = Route.useSearch();
	const selected = profiles.find((profile) => profile.id === search.profile);
	const target = selected ?? profiles[0];
	const profileName = profiles.find(
		(profile) => profile.id === search.in,
	)?.name;
	const groups = profiles
		.map((profile) => ({
			profile,
			channels: channels.filter((channel) => channel.profileId === profile.id),
		}))
		.filter((group) => group.channels.length > 0);

	return (
		<>
			<div className="mb-6 flex flex-wrap items-start justify-between gap-3">
				<h1 className="text-2xl font-semibold">Channels</h1>
				<ConnectButton providers={providers} profileId={target?.id} />
			</div>
			<ResultMessage
				state={{
					result: search.result,
					provider: search.provider,
					profileName,
				}}
			/>
			{groups.length === 0 ? (
				<EmptyState
					icon="channels"
					title="No channels yet"
					description="Connect your LinkedIn, X, TikTok, Bluesky and YouTube accounts and group them into profiles. Then you can post to all of them from one place."
				/>
			) : (
				groups.map((group) => (
					<section
						key={group.profile.id}
						aria-labelledby={`profile-${group.profile.id}`}
						className="mb-8"
					>
						<h2
							id={`profile-${group.profile.id}`}
							className="mb-3 text-sm font-semibold text-slate-700 dark:text-slate-300"
						>
							{group.profile.name}
						</h2>
						<ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
							{group.channels.map((channel) => (
								<ChannelCard key={channel.id} channel={channel} />
							))}
						</ul>
					</section>
				))
			)}
		</>
	);
}
