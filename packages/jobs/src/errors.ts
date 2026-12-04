export type JobErrorCode =
	| "invalid_id"
	| "invalid_payload"
	| "run_at_too_far"
	| "run_at_invalid"
	| "already_exists"
	| "unknown_type"
	| "binding_missing";

export class JobError extends Error {
	readonly code: JobErrorCode;

	constructor(code: JobErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = new.target.name;
		this.code = code;
	}
}

export class JobInvalidIdError extends JobError {
	constructor() {
		super(
			"invalid_id",
			"Job id must match ^[a-zA-Z0-9_][a-zA-Z0-9-_]*$ and be at most 100 characters",
		);
	}
}

export class JobInvalidPayloadError extends JobError {
	constructor(type: string, detail: string) {
		super("invalid_payload", `Invalid payload for job type ${type}: ${detail}`);
	}
}

export class JobRunAtTooFarError extends JobError {
	constructor() {
		super("run_at_too_far", "runAt must be at most 365 days ahead");
	}
}

export class JobRunAtInvalidError extends JobError {
	constructor() {
		super("run_at_invalid", "runAt must be a valid date");
	}
}

export class JobAlreadyExistsError extends JobError {
	constructor(type: string, id: string, options?: ErrorOptions) {
		super(
			"already_exists",
			`A ${type} job with id ${id} already exists`,
			options,
		);
	}
}

export class JobUnknownTypeError extends JobError {
	constructor(type: string) {
		super("unknown_type", `No job type is defined as ${type}`);
	}
}

export class JobBindingMissingError extends JobError {
	constructor(type: string, binding: string) {
		super(
			"binding_missing",
			`Job type ${type} needs the Workflow binding ${binding}`,
		);
	}
}
