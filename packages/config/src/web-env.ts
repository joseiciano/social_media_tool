import { z } from "zod";
import {
	encryptionKey,
	kvBinding,
	optionalEncryptionKey,
	optionalPrivateJwk,
	optionalVar,
	originVar,
	r2Binding,
	rateLimitBinding,
	secret,
	serviceBinding,
	workflowBinding,
} from "./bindings";

/** Add each new binding or secret of the web Worker here. */
export const webEnvSchema = z.object({
	DATABASE_URL: secret(),
	BETTER_AUTH_SECRET: secret(),
	/** The app's fixed public origin. Reset links and trusted origins come from it, never from a request. */
	BETTER_AUTH_URL: originVar(),
	/** AES-256-GCM key for platform tokens: base64 of 32 bytes. */
	TOKEN_ENCRYPTION_KEY: encryptionKey(),
	/** HMAC key for temporary public video links: base64 of 32 bytes. */
	MEDIA_LINK_KEY: encryptionKey(),
	/** The key before a rotation. Reads only. */
	TOKEN_ENCRYPTION_KEY_PREVIOUS: optionalEncryptionKey(),
	/** Shown on the Privacy Policy and Terms: the person or company that runs the tool. Public, not a secret. */
	LEGAL_OPERATOR_NAME: secret(),
	/** Shown on the home page, the footer and both legal pages. Public, not a secret. */
	LEGAL_CONTACT_EMAIL: secret(),
	/** The Bluesky client key: an ES256 JWK as JSON. Make one with `node packages/connections/scripts/make-bluesky-key.mjs`. Same value on both Workers. */
	BLUESKY_CLIENT_PRIVATE_JWK: optionalPrivateJwk(),
	/** The Google OAuth client id of the YouTube provider. Set with `YOUTUBE_CLIENT_SECRET` or not at all. Same value on both Workers. */
	YOUTUBE_CLIENT_ID: optionalVar(),
	/** The Google OAuth client secret of the YouTube provider. Same value on both Workers. */
	YOUTUBE_CLIENT_SECRET: optionalVar(),
	/** `1` when the Google project is in "Testing" status, where refresh tokens last 7 days. */
	YOUTUBE_OAUTH_TESTING: optionalVar(),
	/** The LinkedIn app client id. Set with `LINKEDIN_CLIENT_SECRET` or not at all. Same value on both Workers. */
	LINKEDIN_CLIENT_ID: optionalVar(),
	/** The LinkedIn app client secret. Same value on both Workers. */
	LINKEDIN_CLIENT_SECRET: optionalVar(),
	/** The X app OAuth 2.0 client id. Set with `X_CLIENT_SECRET` or not at all. Same value on both Workers. */
	X_CLIENT_ID: optionalVar(),
	/** The X app OAuth 2.0 client secret. Same value on both Workers. */
	X_CLIENT_SECRET: optionalVar(),
	/** The tool's monthly X spend limit in US dollars. Missing or not a positive number means 25. Same value on both Workers, and set X's own spend cap in the developer console to the same amount. */
	X_MONTHLY_LIMIT_USD: optionalVar(),
	/** The TikTok app client key. Set with `TIKTOK_CLIENT_SECRET` or not at all. Same value on both Workers. */
	TIKTOK_CLIENT_KEY: optionalVar(),
	/** The TikTok app client secret. Same value on both Workers. */
	TIKTOK_CLIENT_SECRET: optionalVar(),
	/** `1` once TikTok has audited the app for public posts. Same value on both Workers. */
	TIKTOK_AUDITED: optionalVar(),
	/** The Buffer app client id. Set with `BUFFER_CLIENT_SECRET` or not at all. Same value on both Workers. Ignored when `DEV_ROUTES` is `1`. */
	BUFFER_CLIENT_ID: optionalVar(),
	/** The Buffer app client secret. Same value on both Workers. */
	BUFFER_CLIENT_SECRET: optionalVar(),
	DEV_ROUTES: optionalVar(),
	DB_WS_PROXY: optionalVar(),
	MEDIA: r2Binding(),
	HEARTBEAT_KV: kvBinding(),
	NOOP_WORKFLOW: workflowBinding(),
	ACCOUNT_DELETION_WORKFLOW: workflowBinding(),
	CREDENTIAL_RELEASE_WORKFLOW: workflowBinding(),
	CREDENTIAL_EXPIRY_WORKFLOW: workflowBinding(),
	PUBLISH_POST_WORKFLOW: workflowBinding(),
	CHANNEL_METRICS_WORKFLOW: workflowBinding(),
	POST_METRICS_WORKFLOW: workflowBinding(),
	JOBS: serviceBinding(),
	AUTH_IP_LIMIT: rateLimitBinding(),
	SIGNIN_EMAIL_LIMIT: rateLimitBinding(),
});
