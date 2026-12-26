import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			main: "./apps/jobs/test/test-worker.ts",
			wrangler: { configPath: "./apps/jobs/wrangler.jsonc" },
			miniflare: {
				workflows: {
					ACCOUNT_DELETION_WORKFLOW: {
						name: "account-deletion",
						className: "AccountDeletionWorkflow",
					},
					CREDENTIAL_RELEASE_WORKFLOW: {
						name: "credential-release",
						className: "CredentialReleaseWorkflow",
					},
					CREDENTIAL_EXPIRY_WORKFLOW: {
						name: "credential-expiry",
						className: "CredentialExpiryWorkflow",
					},
					PUBLISH_POST_WORKFLOW: {
						name: "publish-post",
						className: "PublishPostWorkflow",
					},
					CHANNEL_METRICS_WORKFLOW: {
						name: "channel-metrics",
						className: "ChannelMetricsWorkflow",
					},
					POST_METRICS_WORKFLOW: {
						name: "post-metrics",
						className: "PostMetricsWorkflow",
					},
					SCRIPTED_POST_METRICS_WORKFLOW: {
						name: "scripted-post-metrics",
						className: "ScriptedPostMetricsWorkflow",
					},
					SCRIPTED_CHANNEL_METRICS_WORKFLOW: {
						name: "scripted-channel-metrics",
						className: "ScriptedChannelMetricsWorkflow",
					},
					SCRIPTED_PUBLISH_WORKFLOW: {
						name: "scripted-publish",
						className: "ScriptedPublishWorkflow",
					},
					TEST_JOB_WORKFLOW: { name: "test-job", className: "TestJobWorkflow" },
					ROW_JOB_WORKFLOW: { name: "row-job", className: "RowJobWorkflow" },
					LOOSE_JOB_WORKFLOW: {
						name: "loose-job",
						className: "LooseJobWorkflow",
					},
					VENDOR_JOB_WORKFLOW: {
						name: "vendor-job",
						className: "VendorJobWorkflow",
					},
					TRANSFORM_JOB_WORKFLOW: {
						name: "transform-job",
						className: "TransformJobWorkflow",
					},
				},
				ratelimits: {
					AUTH_IP_LIMIT: {
						namespace_id: "1001",
						simple: { limit: 10, period: 60 },
					},
					SIGNIN_EMAIL_LIMIT: {
						namespace_id: "1002",
						simple: { limit: 5, period: 60 },
					},
				},
				bindings: {
					DATABASE_URL:
						process.env.DATABASE_URL ??
						"postgres://postgres:postgres@postgres:5432/app?sslmode=disable",
					DB_WS_PROXY: process.env.DB_WS_PROXY ?? "localhost:54321/v1",
					BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
					BETTER_AUTH_URL: "http://localhost:5173",
					DEV_ROUTES: "1",
					TOKEN_ENCRYPTION_KEY: "ZGV2LW9ubHktbm90LWEtc2VjcmV0LWtleS0wMTIzNDU=",
					MEDIA_LINK_KEY: "ZGV2LW9ubHktbWVkaWEtbGluay1rZXktMDEyMzQ1Njc=",
					LEGAL_OPERATOR_NAME: "Example Operator",
					LEGAL_CONTACT_EMAIL: "contact@example.com",
					BLUESKY_CLIENT_PRIVATE_JWK: JSON.stringify({
						kty: "EC",
						crv: "P-256",
						x: "Q-azCPnCXk6zp2aTIuKBdwMrUwx_-TuPaTYb2oyFiUw",
						y: "sclTbWTjhBnBd9YcCJIlMJF1BSZAvwTYYKeX9NJKruc",
						d: "T6GntbwuS9fjLqhIRVJKdkm01ouZi1sMxEFm8rDbMYQ",
						kid: "bsky-2026-12-15-3c1857bc",
						alg: "ES256",
						use: "sig",
					}),
					YOUTUBE_CLIENT_ID:
						"fake-youtube-client-id.apps.googleusercontent.com",
					YOUTUBE_CLIENT_SECRET: "fake-youtube-client-secret",
					LINKEDIN_CLIENT_ID: "fake-linkedin-client-id",
					LINKEDIN_CLIENT_SECRET: "fake-linkedin-client-secret",
					X_CLIENT_ID: "fake-x-client-id",
					X_CLIENT_SECRET: "fake-x-client-secret",
					TIKTOK_CLIENT_KEY: "fake-tiktok-client-key",
					TIKTOK_CLIENT_SECRET: "fake-tiktok-client-secret",
				},
			},
		}),
	],
	test: {
		include: [
			"apps/jobs/test/**/*.test.ts",
			"packages/*/src/**/*.test.ts",
			"apps/web/src/**/*.test.ts",
		],
		coverage: {
			provider: "istanbul",
			include: ["packages/*/src/**/*.ts"],
			exclude: ["**/*.test.ts", "**/*.d.ts"],
			reporter: ["text", "lcov"],
			thresholds: { lines: 80 },
		},
	},
});
