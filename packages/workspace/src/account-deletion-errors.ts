export const PASSWORD_INCORRECT_MESSAGE = "Password is incorrect.";
export const EMAIL_MISMATCH_MESSAGE =
	"The email does not match your account email.";
export const DELETION_START_FAILED_MESSAGE =
	"Account deletion could not start. Try again.";
export const INVALID_DELETION_REQUEST_MESSAGE =
	"Enter your email and password.";

export type AccountDeletionErrorCode =
	| "INVALID_DELETION_REQUEST"
	| "PASSWORD_INCORRECT"
	| "EMAIL_MISMATCH"
	| "DELETION_START_FAILED";

export class AccountDeletionError extends Error {
	constructor(
		readonly code: AccountDeletionErrorCode,
		message: string,
		options?: ErrorOptions,
	) {
		super(message, options);
		this.name = new.target.name;
	}
}

export class InvalidDeletionRequestError extends AccountDeletionError {
	constructor() {
		super("INVALID_DELETION_REQUEST", INVALID_DELETION_REQUEST_MESSAGE);
	}
}

export class PasswordIncorrectError extends AccountDeletionError {
	constructor() {
		super("PASSWORD_INCORRECT", PASSWORD_INCORRECT_MESSAGE);
	}
}

export class EmailMismatchError extends AccountDeletionError {
	constructor() {
		super("EMAIL_MISMATCH", EMAIL_MISMATCH_MESSAGE);
	}
}

export class DeletionStartFailedError extends AccountDeletionError {
	constructor(options?: ErrorOptions) {
		super("DELETION_START_FAILED", DELETION_START_FAILED_MESSAGE, options);
	}
}
