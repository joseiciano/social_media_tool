import { z } from "zod";
import type { ProviderAdapter } from "../../contract/adapter";
import type {
	AccountCandidate,
	PlatformId,
	PublishCtx,
	VideoRules,
} from "../../contract/types";
import { PermanentError } from "../../errors";
import {
	expiryFrom,
	fakeAdapter,
	Rejection,
	reconnect,
	SCOPES,
	vendorCall,
} from "../fake/adapter";
import { readFakeAuthorizationCode } from "../fake/authorization";
import { isFakeEnabled } from "../fake/enabled";
import { clearFakeAccessExpiry, getFakeBufferPlanLimit } from "../fake/faults";
import {
	FakeSecret,
	issueFakeTokens,
	useFakeRefreshToken,
} from "../fake/tokens";

/** `accountCount` is the number of Buffer organizations the Fake sign-in gave. `organizationId` is the one chosen. */
export const FakeBufferSecret = FakeSecret.extend({
	organizationId: z.string().min(1).optional(),
});
export type FakeBufferSecret = z.infer<typeof FakeBufferSecret>;

const CHANNELS_PER_ORGANIZATION = 3;

const organizationIdOf = (handle: string, index: number) =>
	`${handle}-org-${index}`;

/**
 * The Buffer channels of one organization. Organization 1 uses the same service ids as the Fake
 * platform's own accounts for this handle (`ada`, `ada-2`, `ada-3`), so a channel can match a
 * direct one. Other organizations use ids of their own.
 */
export function fakeBufferServiceId(
	handle: string,
	organizationIndex: number,
	channelIndex: number,
): string {
	if (organizationIndex === 1) {
		return channelIndex === 1 ? handle : `${handle}-${channelIndex}`;
	}
	return `${handle}-o${organizationIndex}-${channelIndex}`;
}

function organizationIndexOf(
	secret: FakeBufferSecret,
	organizationId: string,
): number | null {
	for (let index = 1; index <= secret.accountCount; index += 1) {
		if (organizationIdOf(secret.handle, index) === organizationId) return index;
	}
	return null;
}

/**
 * The dev-only Buffer adapter (DEV_ROUTES=1). It routes to the Fake platform, signs in at the Fake
 * sign-in page and makes no network call. The real Buffer adapter replaces it in provider-buffer.
 */
export const fakeBufferAdapter = {
	id: "buffer",
	displayName: "Buffer",
	platforms: ["fake"],
	secretSchema: FakeBufferSecret,
	isConfigured: (env) => isFakeEnabled(env),
	capabilities: {
		metrics: false,
		deletePost: false,
		revoke: false,
		refresh: true,
	},

	async planLimits(ctx, cred) {
		return vendorCall(
			ctx,
			cred,
			"planLimits",
			{ fault: null, checkAccess: true },
			async () => ({ channels: await getFakeBufferPlanLimit(ctx.env) }),
		);
	},

	async beginAuthorization(ctx, input) {
		const begun = await fakeAdapter.beginAuthorization(ctx, input);
		const url = new URL(begun.url);
		url.searchParams.set("provider", "buffer");
		return { ...begun, url: url.toString() };
	},

	async completeAuthorization(ctx, input) {
		const signIn = readFakeAuthorizationCode(input.params.get("code") ?? "");
		if (input.params.get("error") || !signIn) {
			throw new PermanentError({
				message: "The Fake Buffer sign-in was not completed.",
				userMessage: "The Fake Buffer sign-in was not completed.",
			});
		}
		return {
			credential: {
				externalAccountId: signIn.handle,
				secret: {
					...issueFakeTokens(),
					handle: signIn.handle,
					accountCount: signIn.accounts,
					// One organization is stored at once, as the real adapter does.
					...(signIn.accounts === 1
						? { organizationId: organizationIdOf(signIn.handle, 1) }
						: {}),
				},
				accessExpiresAt: expiryFrom(ctx.now()),
				refreshExpiresAt: null,
				scopes: SCOPES,
			},
		};
	},

	async listAccounts(ctx, cred, platform) {
		return vendorCall(
			ctx,
			cred,
			"listAccounts",
			{ fault: null, checkAccess: true },
			async () => {
				const { handle, accountCount, organizationId } = cred.secret;
				const accounts: AccountCandidate[] = [];
				if (!organizationId) {
					for (let index = 1; index <= accountCount; index += 1) {
						const id = organizationIdOf(handle, index);
						accounts.push({
							platform: null,
							externalAccountId: id,
							vendorChannelId: id,
							handle: id,
							displayName: `Fake Buffer organization ${index}`,
						});
					}
					return accounts;
				}
				const organization = organizationIndexOf(cred.secret, organizationId);
				if (organization === null || platform !== "fake") return accounts;
				for (let index = 1; index <= CHANNELS_PER_ORGANIZATION; index += 1) {
					const serviceId = fakeBufferServiceId(handle, organization, index);
					accounts.push({
						platform,
						externalAccountId: serviceId,
						vendorChannelId: `fake-buffer-channel-${serviceId}`,
						handle: `@${serviceId}`,
						displayName: `Fake ${serviceId}`,
					});
				}
				return accounts;
			},
		);
	},

	async selectOrganization(_ctx, cred, organizationId) {
		if (organizationIndexOf(cred.secret, organizationId) === null) {
			throw new PermanentError({
				message: "The Fake Buffer organization is not in this account.",
				userMessage: "That Buffer organization is not in your account.",
			});
		}
		return { ...cred.secret, organizationId };
	},

	async refresh(ctx, cred) {
		return vendorCall(
			ctx,
			cred,
			"refresh",
			{ fault: "refresh", checkAccess: false },
			async () => {
				if (!(await useFakeRefreshToken(ctx.env, cred.secret.refreshToken))) {
					throw new Rejection(
						"used_refresh_token",
						reconnect("The refresh token was already used."),
					);
				}
				await clearFakeAccessExpiry(ctx.env, cred.credentialId);
				return {
					secret: { ...cred.secret, ...issueFakeTokens() },
					accessExpiresAt: expiryFrom(ctx.now()),
					refreshExpiresAt: null,
					scopes: SCOPES,
				};
			},
		);
	},

	videoRules: (platform: PlatformId): VideoRules =>
		fakeAdapter.videoRules(platform),

	describePostOptions: (ctx, channel, cred) =>
		fakeAdapter.describePostOptions(ctx, channel, cred),

	postOptionsSchema: () => fakeAdapter.postOptionsSchema(),

	async publish(ctx: PublishCtx, input, cred) {
		const externalPostId = `fake-buffer-post-${input.idempotencyKey}`;
		return vendorCall(
			ctx,
			cred,
			"publish",
			{ fault: "publish", checkAccess: true, externalPostId },
			async () => ({
				externalPostId,
				url: `https://fake.invalid/buffer-post/${externalPostId}`,
			}),
		);
	},
} satisfies ProviderAdapter<typeof FakeBufferSecret>;
