export class ChannelNotFoundError extends Error {
	readonly code = "CHANNEL_NOT_FOUND";

	constructor() {
		super("Channel not found");
		this.name = "ChannelNotFoundError";
	}
}

export class CredentialNotFoundError extends Error {
	readonly code = "CREDENTIAL_NOT_FOUND";

	constructor() {
		super("Credential not found");
		this.name = "CredentialNotFoundError";
	}
}

/** The workspace already has a channel for this platform and account. */
export class DuplicateChannelError extends Error {
	readonly code = "DUPLICATE_CHANNEL";

	constructor() {
		super("This account is already connected");
		this.name = "DuplicateChannelError";
	}
}

/** The profile is not in the workspace, so no channel is created in it. */
export class ChannelProfileNotFoundError extends Error {
	readonly code = "CHANNEL_PROFILE_NOT_FOUND";

	constructor() {
		super("Profile not found");
		this.name = "ChannelProfileNotFoundError";
	}
}

/** The database refused the credential for this channel: wrong workspace, provider or method. */
export class InvalidChannelCredentialError extends Error {
	readonly code = "INVALID_CHANNEL_CREDENTIAL";

	constructor() {
		super("The credential does not fit this channel");
		this.name = "InvalidChannelCredentialError";
	}
}
