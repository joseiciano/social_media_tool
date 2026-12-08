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
