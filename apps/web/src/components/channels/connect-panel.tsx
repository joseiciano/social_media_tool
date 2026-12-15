import type { PlatformId, ProviderId } from "@app/connections";
import { providerDisplayName } from "@app/connections/result-codes";
import type { Profile } from "@app/workspace";
import { useId, useState } from "react";
import type { BufferUsage, ConnectableProvider } from "../../server/channels";
import { PlatformBadge } from "./platform-badge";

const REAL_PLATFORMS: PlatformId[] = [
	"linkedin",
	"x",
	"tiktok",
	"bluesky",
	"youtube",
];
const NOT_SET_UP = "Not set up on this server";

type PlatformOption = {
	platform: PlatformId;
	/** The provider that signs in directly, or null when none is set up. */
	direct: ProviderId | null;
	/** True when a configured Buffer provider routes to this platform. */
	buffer: boolean;
};

/** The five platforms, plus Fake when the server lists it. A platform is available when a configured provider, or a configured Buffer, has it. */
export function platformOptions(
	providers: ConnectableProvider[],
): PlatformOption[] {
	const listed = providers.some((provider) =>
		provider.platforms.includes("fake"),
	);
	const platforms: PlatformId[] = listed
		? [...REAL_PLATFORMS, "fake"]
		: REAL_PLATFORMS;
	return platforms.map((platform) => ({
		platform,
		direct:
			providers.find(
				(provider) =>
					provider.id !== "buffer" &&
					provider.configured &&
					provider.platforms.includes(platform),
			)?.id ?? null,
		buffer: providers.some(
			(provider) =>
				provider.id === "buffer" &&
				provider.configured &&
				provider.platforms.includes(platform),
		),
	}));
}

const FIELD =
	"mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100";
const LEGEND = "text-sm font-medium";
const NOTE = "text-xs text-slate-600 dark:text-slate-400";

function Choice(props: {
	name: string;
	value: string;
	checked: boolean;
	disabled?: boolean;
	onChange: () => void;
	label: string;
	note?: string;
	badge?: PlatformId;
	describedBy: string;
	children?: never;
}) {
	return (
		<label
			className={`block rounded-lg border p-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-indigo-600 ${props.checked ? "border-indigo-600 ring-1 ring-indigo-600" : "border-slate-300 dark:border-slate-600"} ${props.disabled ? "cursor-not-allowed bg-slate-50 opacity-80 dark:bg-slate-950" : "cursor-pointer hover:border-indigo-500"}`}
		>
			<input
				type="radio"
				name={props.name}
				value={props.value}
				checked={props.checked}
				disabled={props.disabled}
				onChange={props.onChange}
				aria-describedby={props.note ? props.describedBy : undefined}
				className="sr-only"
			/>
			<span className="flex items-center gap-2 text-sm font-medium">
				{props.badge ? (
					<PlatformBadge platform={props.badge} size="sm" />
				) : null}
				{props.label}
			</span>
			{props.note ? (
				<span id={props.describedBy} className={`mt-1 block ${NOTE}`}>
					{props.note}
				</span>
			) : null}
		</label>
	);
}

/**
 * The connect panel body: profile, platform, an optional account hint and "Connect directly" or
 * "Through Buffer". "Connect directly" is a plain GET form to `/connect/<provider>/start`, because
 * the browser must follow the redirects to the platform.
 */
export function ConnectPanel(props: {
	profiles: Profile[];
	providers: ConnectableProvider[];
	buffer: BufferUsage | null;
	defaultProfileId: string | undefined;
}) {
	const { profiles, providers } = props;
	const ids = useId();
	const options = platformOptions(providers);
	const [profileId, setProfileId] = useState(
		props.defaultProfileId ?? profiles[0]?.id ?? "",
	);
	const [platform, setPlatform] = useState<PlatformId | null>(
		options.find((option) => option.platform === "fake" && option.direct)
			?.platform ??
			options.find((option) => option.direct)?.platform ??
			options.find((option) => option.buffer)?.platform ??
			null,
	);
	const bufferReady = providers.some(
		(provider) => provider.id === "buffer" && provider.configured,
	);
	const current = options.find((option) => option.platform === platform);
	const direct = current?.direct ?? null;
	const [via, setVia] = useState<"api" | "buffer">(
		!direct && current?.buffer ? "buffer" : "api",
	);
	const bufferFull = props.buffer
		? props.buffer.used >= props.buffer.limit
		: false;
	const bufferDisabled = !current?.buffer || bufferFull;
	const provider: ProviderId | null =
		via === "buffer" ? (bufferDisabled ? null : "buffer") : direct;
	const platformName = platform ? providerDisplayName(platform) : null;
	const connectInput =
		via === "api" && direct
			? providers.find((entry) => entry.id === direct)?.connectInput
			: undefined;
	const bufferNote = !bufferReady
		? `Uses your Buffer plan. No insights. ${NOT_SET_UP}.`
		: props.buffer
			? bufferFull
				? `Buffer is not available: all ${props.buffer.limit} Buffer channels are in use.`
				: `Uses your Buffer plan. No insights. ${props.buffer.used} of ${props.buffer.limit} Buffer channels used.`
			: "Uses your Buffer plan. No insights.";

	return (
		<form
			method="get"
			action={provider ? `/connect/${provider}/start` : undefined}
			className="space-y-5"
		>
			<input
				type="hidden"
				name="intent"
				value={via === "buffer" ? "connect_buffer" : "connect"}
			/>
			<div>
				<label htmlFor={`${ids}-profile`} className={LEGEND}>
					Profile
				</label>
				<select
					id={`${ids}-profile`}
					name="profile"
					value={profileId}
					onChange={(event) => setProfileId(event.target.value)}
					className={FIELD}
				>
					{profiles.map((profile) => (
						<option key={profile.id} value={profile.id}>
							{profile.name}
						</option>
					))}
				</select>
			</div>

			<div role="radiogroup" aria-labelledby={`${ids}-platform-legend`}>
				<p id={`${ids}-platform-legend`} className={LEGEND}>
					Platform
				</p>
				<div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
					{options.map((option) => (
						<Choice
							key={option.platform}
							name="platform"
							value={option.platform}
							checked={platform === option.platform}
							disabled={!option.direct && !option.buffer}
							onChange={() => {
								setPlatform(option.platform);
								setVia(option.direct ? "api" : "buffer");
							}}
							label={providerDisplayName(option.platform)}
							badge={option.platform}
							{...(option.direct || option.buffer ? {} : { note: NOT_SET_UP })}
							describedBy={`${ids}-platform-${option.platform}`}
						/>
					))}
				</div>
			</div>

			<div>
				<label htmlFor="connect-input" className={LEGEND}>
					{connectInput?.label ?? "Account handle (optional)"}
				</label>
				<input
					id="connect-input"
					name="hint"
					type="text"
					maxLength={200}
					autoComplete="off"
					{...(connectInput ? { placeholder: connectInput.placeholder } : {})}
					aria-describedby={`${ids}-hint-note`}
					className={FIELD}
				/>
				<p id={`${ids}-hint-note`} className={`mt-1 ${NOTE}`}>
					Fills in the sign-in page when the platform supports it.
				</p>
			</div>

			<div role="radiogroup" aria-labelledby={`${ids}-via-legend`}>
				<p id={`${ids}-via-legend`} className={LEGEND}>
					How to post
				</p>
				<div className="mt-2 grid gap-2">
					<Choice
						name="via"
						value="api"
						checked={via === "api"}
						disabled={!direct}
						onChange={() => setVia("api")}
						label="Connect directly"
						note={
							direct
								? `Uses the ${platformName ?? "platform"} API. Includes insights.`
								: NOT_SET_UP
						}
						describedBy={`${ids}-via-api`}
					/>
					<Choice
						name="via"
						value="buffer"
						checked={via === "buffer"}
						disabled={bufferDisabled}
						onChange={() => setVia("buffer")}
						label="Through Buffer"
						note={bufferNote}
						describedBy={`${ids}-via-buffer`}
					/>
				</div>
			</div>

			<div>
				<button
					type="submit"
					disabled={!provider || !profileId}
					aria-describedby={provider ? undefined : `${ids}-submit-note`}
					className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-700 dark:disabled:bg-slate-800 dark:disabled:text-slate-300"
				>
					{platformName ? `Connect ${platformName}` : "Connect"}
				</button>
				{provider ? null : (
					<p id={`${ids}-submit-note`} className={`mt-2 ${NOTE}`}>
						{profiles.length === 0
							? "Create a profile first."
							: options.some((option) => option.direct || option.buffer)
								? "Choose a platform first."
								: "No platform is set up on this server."}
					</p>
				)}
			</div>
		</form>
	);
}
