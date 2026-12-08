export type { ProviderAdapter } from "./contract/adapter";
export type {
	AccountCandidate,
	AccountMetrics,
	AdapterCtx,
	ChannelRef,
	Cred,
	NewCredential,
	PlatformId,
	PostMetrics,
	PostOptionChoice,
	PostOptionField,
	ProviderId,
	PublishCtx,
	PublishInput,
	PublishResult,
	RefreshedCredential,
	VideoRules,
	VideoSource,
} from "./contract/types";
export {
	decryptSecret,
	encryptSecret,
	SecretDecryptionError,
	type SecretLocation,
} from "./crypto/encrypt-secret";
export {
	createKeyRing,
	isValidKey,
	type KeyRing,
	keyIdOf,
} from "./crypto/key-ring";
export {
	classifyError,
	isTypedError,
	PermanentError,
	ReconnectNeededError,
	RetryableError,
	type TypedError,
	UnknownOutcomeError,
} from "./errors";
export {
	createChannel,
	getChannel,
	listChannels,
	type NewChannel,
} from "./stores/channel-store";
export {
	getCredential,
	type StoredCredential,
	upsertCredential,
} from "./stores/credential-store";
export {
	ChannelNotFoundError,
	ChannelProfileNotFoundError,
	CredentialNotFoundError,
	DuplicateChannelError,
	InvalidChannelCredentialError,
} from "./stores/errors";
