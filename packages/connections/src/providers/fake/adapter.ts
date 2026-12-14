import { z } from "zod";
import type { ProviderAdapter } from "../../contract/adapter";
import type {
	AccountCandidate,
	AdapterCtx,
	Cred,
	PlatformId,
	PostMetrics,
	PublishCtx,
	VideoRules,
} from "../../contract/types";
import {
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	UnknownOutcomeError,
} from "../../errors";
import {
	FAKE_AUTHORIZE_PATH,
	readFakeAuthorizationCode,
} from "./authorization";
import { type FakeCall, type FakeCallName, recordFakeCall } from "./calls";
import { isFakeEnabled } from "./enabled";
import {
	clearFakeAccessExpiry,
	type FakeFaultCall,
	type FakeFaultResult,
	isFakeAccessExpired,
	takeFakeFault,
} from "./faults";
import {
	ACCESS_TOKEN_SECONDS,
	FakeSecret,
	issueFakeTokens,
	useFakeRefreshToken,
} from "./tokens";

export const SCOPES = ["fake.read", "fake.publish"];

export function expiryFrom(now: Date): Date {
	return new Date(now.getTime() + ACCESS_TOKEN_SECONDS * 1000);
}

const DAY_MS = 24 * 60 * 60 * 1000;

function refreshEndFrom(now: Date, days: number | undefined): Date | null {
	return days === undefined ? null : new Date(now.getTime() + days * DAY_MS);
}

type Outcome = FakeCall["outcome"];

/** Thrown inside a call body to record an outcome and fail with a typed error. */
export class Rejection {
	constructor(
		readonly outcome: Outcome,
		readonly error: Error,
	) {}
}

export const reconnect = (message: string) =>
	new ReconnectNeededError({ message });

function faultError(result: Exclude<FakeFaultResult, "ok">): Error {
	switch (result) {
		case "retryable":
			return new RetryableError({
				message: "The Fake platform is busy.",
				retryAfterSeconds: 1,
			});
		case "permanent":
			return new PermanentError({
				message: "The Fake platform refused the request.",
				userMessage: "The Fake platform refused this request.",
			});
		case "reconnect":
			return reconnect("The Fake platform rejected the sign-in.");
		case "unknown_outcome":
			return new UnknownOutcomeError({
				message: "The Fake platform did not answer.",
			});
	}
}

/**
 * Runs one Fake vendor call and records it. The fault switch decides the result first. An
 * access token past its expiry, or expired by the switch, is the vendor's 401: `ReconnectNeededError`.
 */
export async function vendorCall<T>(
	ctx: AdapterCtx,
	cred: Pick<Cred<unknown>, "credentialId" | "accessExpiresAt">,
	call: FakeCallName,
	options: {
		fault: FakeFaultCall | null;
		checkAccess: boolean;
		externalPostId?: string;
	},
	body: () => Promise<T>,
): Promise<T> {
	const record = (outcome: Outcome) =>
		recordFakeCall(ctx.env, {
			credentialId: cred.credentialId,
			call,
			outcome,
			at: ctx.now().toISOString(),
			...(options.externalPostId
				? { externalPostId: options.externalPostId }
				: {}),
		});
	if (options.checkAccess) {
		const timedOut =
			cred.accessExpiresAt !== null && cred.accessExpiresAt <= ctx.now();
		if (timedOut || (await isFakeAccessExpired(ctx.env, cred.credentialId))) {
			await record("expired_token");
			throw reconnect("The access token expired.");
		}
	}
	const result = options.fault
		? await takeFakeFault(ctx.env, options.fault)
		: "ok";
	if (result !== "ok") {
		await record(result);
		throw faultError(result);
	}
	try {
		const value = await body();
		await record("ok");
		return value;
	} catch (error) {
		if (error instanceof Rejection) {
			await record(error.outcome);
			throw error.error;
		}
		throw error;
	}
}

const metrics = (externalPostId: string): PostMetrics => ({
	externalPostId,
	views: 100,
	likes: 10,
	comments: 2,
	shares: 1,
	watchMinutes: 5,
	averageViewSeconds: 12,
	averageViewPercent: 40,
});

const PostOptions = z.object({
	visibility: z.enum(["public", "private"]).default("public"),
});

export const fakeAdapter = {
	id: "fake",
	displayName: "Fake",
	platforms: ["fake"],
	secretSchema: FakeSecret,
	isConfigured: (env) => isFakeEnabled(env),
	capabilities: {
		metrics: true,
		deletePost: false,
		revoke: true,
		refresh: true,
	},

	async beginAuthorization(ctx, input) {
		const url = new URL(FAKE_AUTHORIZE_PATH, ctx.env.BETTER_AUTH_URL);
		url.searchParams.set("redirect_uri", input.redirectUri);
		url.searchParams.set("state", input.state);
		if (input.hint) url.searchParams.set("hint", input.hint);
		return { url: url.toString(), state: input.state, pending: null };
	},

	async completeAuthorization(ctx, input) {
		const error = input.params.get("error");
		if (error) {
			throw new PermanentError({
				message: "The Fake sign-in was not completed.",
				userMessage: "The Fake sign-in was not completed.",
			});
		}
		const signIn = readFakeAuthorizationCode(input.params.get("code") ?? "");
		if (!signIn) {
			throw new PermanentError({
				message: "The Fake authorization code is not valid.",
				userMessage: "The Fake sign-in code is not valid.",
			});
		}
		return {
			credential: {
				externalAccountId: signIn.handle,
				secret: {
					...issueFakeTokens(),
					handle: signIn.handle,
					accountCount: signIn.accounts,
					...(signIn.refreshDays === undefined
						? {}
						: { refreshLifetimeDays: signIn.refreshDays }),
				},
				accessExpiresAt: expiryFrom(ctx.now()),
				refreshExpiresAt: refreshEndFrom(ctx.now(), signIn.refreshDays),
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
				const { handle, accountCount } = cred.secret;
				const accounts: AccountCandidate[] = [];
				for (let index = 1; index <= accountCount; index += 1) {
					const id = index === 1 ? handle : `${handle}-${index}`;
					const limited =
						handle.startsWith("limited") && index === accountCount;
					accounts.push({
						platform,
						externalAccountId: id,
						vendorChannelId: `fake-channel-${id}`,
						handle: `@${id}`,
						displayName: `Fake ${id}`,
						...(limited ? { disabledReason: "Needs a business account" } : {}),
					});
				}
				return accounts;
			},
		);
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
					refreshExpiresAt:
						cred.secret.refreshLifetimeDays === undefined
							? cred.refreshExpiresAt
							: refreshEndFrom(ctx.now(), cred.secret.refreshLifetimeDays),
					scopes: SCOPES,
				};
			},
		);
	},

	async revoke(ctx, cred) {
		await vendorCall(
			ctx,
			cred,
			"revoke",
			{ fault: "revoke", checkAccess: false },
			async () => undefined,
		);
	},

	videoRules: (_platform: PlatformId): VideoRules => ({
		containers: ["mp4"],
		codecs: ["h264"],
		minDurationSeconds: 1,
		maxDurationSeconds: 600,
		maxFileSizeBytes: 1024 ** 3,
		aspectRatios: [],
		sizeRange: { minWidth: 1, maxWidth: 4096, minHeight: 1, maxHeight: 4096 },
		captionMaxLength: 500,
	}),

	async describePostOptions(_ctx, _channel, _cred) {
		return [
			{
				type: "select",
				id: "visibility",
				label: "Visibility",
				choices: [
					{ value: "public", label: "Public" },
					{ value: "private", label: "Private" },
				],
				default: "public",
			},
		];
	},

	postOptionsSchema: () => PostOptions,

	async publish(ctx: PublishCtx, input, cred) {
		const externalPostId = `fake-post-${input.idempotencyKey}`;
		return ctx.step("publish", () =>
			vendorCall(
				ctx,
				cred,
				"publish",
				{ fault: "publish", checkAccess: true, externalPostId },
				async () => ({
					externalPostId,
					url: `https://fake.invalid/post/${externalPostId}`,
				}),
			),
		);
	},

	async fetchPostMetrics(ctx, cred, _channel, externalPostIds) {
		return vendorCall(
			ctx,
			cred,
			"metrics",
			{ fault: "metrics", checkAccess: true },
			async () => externalPostIds.map(metrics),
		);
	},

	async fetchAccountMetrics(ctx, cred, _channel) {
		return vendorCall(
			ctx,
			cred,
			"metrics",
			{ fault: "metrics", checkAccess: true },
			async () => ({
				followers: 1000,
				audience: [{ ageGroup: "25-34", gender: "female", percent: 100 }],
			}),
		);
	},
} satisfies ProviderAdapter<typeof FakeSecret>;
