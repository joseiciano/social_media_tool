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

/** The choice is missing, expired, used, or belongs to another user or workspace. */
export class ChoiceNotFoundError extends Error {
	readonly code = "CHOICE_NOT_FOUND";

	constructor() {
		super("This account list is no longer available");
		this.name = "ChoiceNotFoundError";
	}
}

/** The chosen ids are empty, are not in the stored candidates, or name a candidate that cannot be added. */
export class InvalidChoiceSelectionError extends Error {
	readonly code = "INVALID_CHOICE_SELECTION";

	constructor() {
		super("The chosen accounts are not valid");
		this.name = "InvalidChoiceSelectionError";
	}
}

/** Adding these channels would use more Buffer channels than the Buffer plan allows. */
export class BufferLimitReachedError extends Error {
	readonly code = "BUFFER_LIMIT_REACHED";

	constructor() {
		super("All Buffer channels are in use");
		this.name = "BufferLimitReachedError";
	}
}

/** The platform cannot switch between its API and Buffer, or the switch needs the platform sign-in. */
export class PublishMethodChangeRefusedError extends Error {
	readonly code = "PUBLISH_METHOD_CHANGE_REFUSED";

	constructor(readonly reason: "platform_not_switchable" | "needs_sign_in") {
		super(
			reason === "needs_sign_in"
				? "Switching to the platform API needs the platform sign-in"
				: "This platform cannot switch its publish method",
		);
		this.name = "PublishMethodChangeRefusedError";
	}
}

/** No Buffer channel of the workspace names the same platform account as this channel. */
export class BufferChannelNotFoundError extends Error {
	readonly code = "BUFFER_CHANNEL_NOT_FOUND";

	constructor() {
		super("No Buffer channel matches this account");
		this.name = "BufferChannelNotFoundError";
	}
}
