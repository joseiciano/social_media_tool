import type { z } from "zod";
import type {
	AccountCandidate,
	AccountMetrics,
	AdapterCtx,
	ChannelRef,
	Cred,
	NewCredential,
	PlatformId,
	PostMetrics,
	PostOptionField,
	ProviderId,
	PublishCtx,
	PublishInput,
	PublishResult,
	RefreshedCredential,
	VideoRules,
} from "./types";

/** One plain object per provider module. Check it with `satisfies ProviderAdapter`. */
export type ProviderAdapter<S extends z.ZodType = z.ZodType> = {
	id: ProviderId;
	displayName: string;
	platforms: PlatformId[];
	secretSchema: S;
	isConfigured(env: Env): boolean;
	capabilities: {
		metrics: boolean;
		deletePost: boolean;
		revoke: boolean;
		refresh: boolean;
	};
	planLimits?(
		ctx: AdapterCtx,
		cred: Cred<z.infer<S>>,
	): Promise<{ channels: number }>;
	connectInput?: { label: string; placeholder: string };
	beginAuthorization(
		ctx: AdapterCtx,
		input: { redirectUri: string; state: string; hint?: string },
	): Promise<{ url: string; state: string; pending: unknown }>;
	completeAuthorization(
		ctx: AdapterCtx,
		input: {
			redirectUri: string;
			params: URLSearchParams;
			pending: unknown;
		},
	): Promise<{ credential: NewCredential<z.infer<S>> }>;
	listAccounts(
		ctx: AdapterCtx,
		cred: Cred<z.infer<S>>,
		platform: PlatformId,
	): Promise<AccountCandidate[]>;
	refresh?(
		ctx: AdapterCtx,
		cred: Cred<z.infer<S>>,
	): Promise<RefreshedCredential<z.infer<S>>>;
	revoke?(ctx: AdapterCtx, cred: Cred<z.infer<S>>): Promise<void>;
	videoRules(platform: PlatformId): VideoRules;
	countCaption?(platform: PlatformId, text: string): number;
	describePostOptions(
		ctx: AdapterCtx,
		channel: ChannelRef,
		cred: Cred<z.infer<S>>,
	): Promise<PostOptionField[]>;
	postOptionsSchema(platform: PlatformId): z.ZodType;
	publish(
		ctx: PublishCtx,
		input: PublishInput,
		cred: Cred<z.infer<S>>,
	): Promise<PublishResult>;
	deletePost?(
		ctx: AdapterCtx,
		cred: Cred<z.infer<S>>,
		channel: ChannelRef,
		externalPostId: string,
	): Promise<void>;
	selectOrganization?(
		ctx: AdapterCtx,
		cred: Cred<z.infer<S>>,
		organizationId: string,
	): Promise<z.infer<S>>;
	fetchPostMetrics?(
		ctx: AdapterCtx,
		cred: Cred<z.infer<S>>,
		channel: ChannelRef,
		externalPostIds: string[],
	): Promise<PostMetrics[]>;
	fetchAccountMetrics?(
		ctx: AdapterCtx,
		cred: Cred<z.infer<S>>,
		channel: ChannelRef,
	): Promise<AccountMetrics>;
};
