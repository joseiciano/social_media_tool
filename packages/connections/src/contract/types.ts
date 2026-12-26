export type PlatformId =
	| "linkedin"
	| "x"
	| "tiktok"
	| "bluesky"
	| "youtube"
	| "fake";
export type ProviderId = PlatformId | "buffer";

export type AdapterCtx = {
	env: Env;
	/** Adapters call vendors only through this. */
	fetch: typeof fetch;
	log: (msg: string, fields?: Record<string, unknown>) => void;
	now: () => Date;
};

/**
 * The slice of the job that `PublishCtx` needs. `step` is `vendorStep` bound to the publish job
 * and `sleep` is the job's sleep. Ticket 14 binds the values.
 */
export type PublishCtx = AdapterCtx & {
	step: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
	sleep: (name: string, seconds: number) => Promise<void>;
	/**
	 * A current credential for this channel, read through the same locked refresh as every other use.
	 * The `cred` passed to `publish` is read once and does not change after a sleep, so a step that
	 * runs later asks for a fresh one first. Call it inside a step callback only (a body call would run again on a Workflow replay), and never
	 * keep its result in a step result. Throws `ReconnectNeededError` when the sign-in is gone. Optional:
	 * a context without it (the Fake, a unit test) keeps the `cred` it was given; use
	 * `freshCredentialOf`.
	 */
	freshCredential?: <T = unknown>(
		options?: FreshCredentialOptions,
	) => Promise<Cred<T>>;
};

export type FreshCredentialOptions = {
	/**
	 * The access token must stay valid at least this many milliseconds, or it is refreshed first.
	 * Default and lowest value `REFRESH_WINDOW_MS` (5 minutes), the same window `withChannelCredential` uses. A token that lives shorter than the value is refreshed on every call, so ask for less than the token's life. At most
	 * `MAX_MIN_VALIDITY_MS` (30 minutes): a larger value would refresh a token that lives 60 minutes
	 * on every call.
	 */
	minValidityMs?: number;
};

/** A stored credential, decrypted, as the adapter sees it. */
export type Cred<T> = {
	credentialId: string;
	workspaceId: string;
	externalAccountId: string;
	secret: T;
	accessExpiresAt: Date | null;
	refreshExpiresAt: Date | null;
	scopes: string[];
};

export type NewCredential<T> = {
	externalAccountId: string;
	secret: T;
	accessExpiresAt: Date | null;
	refreshExpiresAt: Date | null;
	scopes: string[];
};

export type RefreshedCredential<T> = {
	secret: T;
	accessExpiresAt: Date | null;
	refreshExpiresAt: Date | null;
	scopes?: string[];
};

/** `platform` null: a Buffer organization to choose before its channels. `disabledReason`: shown, not selectable. */
export type AccountCandidate = {
	platform: PlatformId | null;
	externalAccountId: string;
	vendorChannelId: string;
	handle: string;
	displayName: string;
	disabledReason?: string;
};

export type ChannelRef = {
	id: string;
	workspaceId: string;
	profileId: string | null;
	platform: PlatformId;
	handle: string;
	displayName: string;
	publishVia: "api" | "buffer";
	vendorChannelId: string;
	provider: ProviderId;
	/** The credential's status. */
	status: "active" | "reconnect_needed";
};

/** A metric the platform does not give is null. */
export type PostMetrics = {
	externalPostId: string;
	views: number | null;
	likes: number | null;
	comments: number | null;
	shares: number | null;
	watchMinutes: number | null;
	averageViewSeconds: number | null;
	averageViewPercent: number | null;
};

export type AccountMetrics = {
	followers: number | null;
	/** Share of views by age group and gender. */
	audience: { ageGroup: string; gender: string; percent: number }[] | null;
};

export type VideoRules = {
	containers: string[];
	codecs: string[];
	minDurationSeconds: number;
	maxDurationSeconds: number;
	maxFileSizeBytes: number;
	/** Allowed aspect ratios as `width:height` strings, for example `9:16`. Empty when `sizeRange` applies. */
	aspectRatios: string[];
	sizeRange: {
		minWidth: number;
		maxWidth: number;
		minHeight: number;
		maxHeight: number;
	} | null;
	captionMaxLength: number;
};

type PostOptionBase = {
	id: string;
	label: string;
	help?: string;
	required?: boolean;
	disabled?: boolean;
	disabledReason?: string;
	showWhen?: { field: string; equals: string | boolean };
};

export type PostOptionChoice = {
	value: string;
	label: string;
	disabled?: boolean;
	disabledReason?: string;
};

export type PostOptionField =
	| (PostOptionBase & { type: "text"; default?: string })
	| (PostOptionBase & {
			type: "select";
			choices: PostOptionChoice[];
			default?: string;
	  })
	| (PostOptionBase & { type: "boolean"; default?: boolean })
	| (PostOptionBase & {
			type: "notice";
			text: string;
			links?: { text: string; href: string }[];
			placement: "section" | "beforeSubmit";
	  });

/** Implemented by media-library. `read` sends bytes; `publicUrl` is for vendors that pull the file. */
export type VideoSource = {
	sizeBytes: number;
	contentType: string;
	durationSeconds: number;
	width: number;
	height: number;
	read(range?: {
		offset: number;
		length: number;
	}): Promise<ReadableStream<Uint8Array>>;
	publicUrl(): Promise<string>;
};

export type PublishInput = {
	channel: ChannelRef;
	video: VideoSource;
	caption: string;
	options: unknown;
	idempotencyKey: string;
};

export type PublishResult = { externalPostId: string; url: string | null };
