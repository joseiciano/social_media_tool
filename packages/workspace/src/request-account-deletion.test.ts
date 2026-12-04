import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { JobAlreadyExistsError, startJob } from "@app/jobs";
import { createTestUsers, type TestUser } from "@app/testing";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	DELETION_START_FAILED_MESSAGE,
	DeletionStartFailedError,
	EmailMismatchError,
	InvalidDeletionRequestError,
	PASSWORD_INCORRECT_MESSAGE,
	PasswordIncorrectError,
} from "./account-deletion-errors";
import { accountDeletionJobId } from "./account-deletion-workflow";
import { requestAccountDeletion } from "./request-account-deletion";

const dbConfig = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});
const workflow = (env as unknown as Record<string, Workflow>)
	.ACCOUNT_DELETION_WORKFLOW as Workflow;

const sql = <T>(text: string, params: unknown[] = []) =>
	withStepDb(
		dbConfig,
		async () => (await getDb().query(text, params)).rows as T[],
	);

type Start = typeof startJob;
type Call = { type: string; payload: unknown; id: string };

/** A stand-in for the Workflow binding that records every start and starts nothing. */
function recordingStart(calls: Call[], failWith?: () => Error): Start {
	return async (type, payload, options) => {
		calls.push({ type, payload, id: options.id });
		const duplicate = calls.filter((call) => call.id === options.id).length > 1;
		if (duplicate) throw new JobAlreadyExistsError(type, options.id);
		if (failWith) throw failWith();
		return { id: options.id };
	};
}

async function requestedAtOf(user: TestUser): Promise<number | null> {
	const rows = await sql<{ ms: string | null }>(
		"SELECT floor(extract(epoch FROM deletion_requested_at) * 1000)::bigint AS ms FROM workspace WHERE id = $1",
		[user.workspaceId],
	);
	const ms = rows[0]?.ms;
	return ms === null || ms === undefined ? null : Number(ms);
}

async function sessionCount(user: TestUser): Promise<number> {
	const rows = await sql<{ n: string }>(
		'SELECT count(*) AS n FROM session WHERE "userId" = $1',
		[user.userId],
	);
	return Number(rows[0]?.n);
}

async function userExists(user: TestUser): Promise<boolean> {
	const rows = await sql('SELECT 1 FROM "user" WHERE id = $1', [user.userId]);
	return rows.length === 1;
}

function request(
	user: TestUser,
	input: unknown,
	start: Start,
	revokeFails = false,
) {
	return users.inRequest(({ auth }) => {
		if (revokeFails) {
			vi.spyOn(auth.api, "revokeSessions").mockRejectedValue(
				new Error("revoke failed"),
			);
		}
		return requestAccountDeletion({
			auth,
			session: {
				userId: user.userId,
				workspaceId: user.workspaceId,
				email: user.email,
			},
			headers: user.headers,
			input,
			start,
		});
	});
}

function logged(spy: { mock: { calls: unknown[][] } }) {
	return spy.mock.calls.map(
		(call) => JSON.parse(String(call[0])) as Record<string, unknown>,
	);
}

let errorLog: { mock: { calls: unknown[][] } };

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => users.cleanup());

describe("requestAccountDeletion", () => {
	it("rejects a wrong password and deletes nothing", async () => {
		const user = await users.create("wrong-password");
		const calls: Call[] = [];
		const result = request(
			user,
			{ email: user.email, password: "not the password" },
			recordingStart(calls),
		);
		await expect(result).rejects.toBeInstanceOf(PasswordIncorrectError);
		await expect(result).rejects.toThrow(PASSWORD_INCORRECT_MESSAGE);
		expect(calls).toEqual([]);
		expect(await requestedAtOf(user)).toBeNull();
		expect(await sessionCount(user)).toBe(1);
	});

	it("rejects a different email and deletes nothing", async () => {
		const user = await users.create("wrong-email");
		const calls: Call[] = [];
		await expect(
			request(
				user,
				{ email: `other-${user.email}`, password: user.password },
				recordingStart(calls),
			),
		).rejects.toBeInstanceOf(EmailMismatchError);
		expect(calls).toEqual([]);
		expect(await requestedAtOf(user)).toBeNull();
		expect(await sessionCount(user)).toBe(1);
	});

	it("rejects input that is not an email and a password", async () => {
		const user = await users.create("bad-input");
		await expect(
			request(user, { email: user.email }, recordingStart([])),
		).rejects.toBeInstanceOf(InvalidDeletionRequestError);
		expect(await requestedAtOf(user)).toBeNull();
	});

	it("sets requestedAt once, starts the Workflow once with the Unix ms id, and revokes every session", async () => {
		const user = await users.create("ok");
		await users.inRequest(({ auth }) =>
			auth.api.signInEmail({
				body: { email: user.email, password: user.password },
			}),
		);
		expect(await sessionCount(user)).toBe(2);
		const calls: Call[] = [];

		const { requestedAt } = await request(
			user,
			{ email: user.email, password: user.password },
			recordingStart(calls),
		);

		expect(await requestedAtOf(user)).toBe(requestedAt);
		expect(calls).toEqual([
			{
				type: "account-deletion",
				id: `account-deletion-${user.workspaceId}-${requestedAt}`,
				payload: {
					userId: user.userId,
					workspaceId: user.workspaceId,
					requestedAt,
				},
			},
		]);
		expect(calls[0]?.id).toBe(
			accountDeletionJobId(user.workspaceId, requestedAt),
		);
		expect(await sessionCount(user)).toBe(0);
	});

	it("a second request while deletion is pending keeps requestedAt and starts no second Workflow", async () => {
		const user = await users.create("twice");
		const calls: Call[] = [];
		const start = recordingStart(calls);
		const input = { email: user.email, password: user.password };

		const first = await request(user, input, start, true);
		await new Promise((resolve) => setTimeout(resolve, 20));
		const second = await request(user, input, start, true);

		expect(second.requestedAt).toBe(first.requestedAt);
		expect(await requestedAtOf(user)).toBe(first.requestedAt);
		expect(calls).toHaveLength(2);
		expect(calls[1]?.id).toBe(calls[0]?.id);
		expect(logged(errorLog).map((line) => line.msg)).toEqual([
			"account_deletion_revoke_failed",
			"account_deletion_revoke_failed",
		]);
		expect(logged(errorLog)[0]).toMatchObject({
			workspaceId: user.workspaceId,
			error: "revoke failed",
		});
		expect(await sessionCount(user)).toBe(1);
	});

	it("a start that fails clears requestedAt, logs the workspace id and keeps the sessions", async () => {
		const user = await users.create("start-fails");
		const calls: Call[] = [];
		const result = request(
			user,
			{ email: user.email, password: user.password },
			recordingStart(calls, () => new Error("workflows are down")),
		);

		await expect(result).rejects.toBeInstanceOf(DeletionStartFailedError);
		await expect(result).rejects.toThrow(DELETION_START_FAILED_MESSAGE);
		expect(calls).toHaveLength(1);
		expect(await requestedAtOf(user)).toBeNull();
		expect(await sessionCount(user)).toBe(1);
		expect(logged(errorLog)).toEqual([
			expect.objectContaining({
				level: "error",
				msg: "account_deletion_start_failed",
				workspaceId: user.workspaceId,
				error: "workflows are down",
			}),
		]);
	});

	it("an instance created by a start that reported a failure does nothing, and the next request runs the deletion", async () => {
		const user = await users.create("stray");
		const input = { email: user.email, password: user.password };
		const calls: Call[] = [];

		await expect(
			request(
				user,
				input,
				recordingStart(calls, () => new Error("timed out")),
			),
		).rejects.toBeInstanceOf(DeletionStartFailedError);
		expect(await requestedAtOf(user)).toBeNull();

		// The instance appears after the failure was reported and the column was cleared.
		const stray = calls[0];
		if (!stray) throw new Error("The first request started nothing");
		{
			await using instance = await introspectWorkflowInstance(
				workflow,
				stray.id,
			);
			await instance.modify(async (m) => {
				await m.disableSleeps();
				await m.disableRetryDelays();
			});
			await startJob(stray.type, stray.payload, { id: stray.id });
			await instance.waitForStatus("complete");
			expect(await instance.getOutput()).toEqual({ ran: false });
		}
		expect(await userExists(user)).toBe(true);
		expect(await sessionCount(user)).toBe(1);

		await new Promise((resolve) => setTimeout(resolve, 20));
		let next: Awaited<ReturnType<typeof introspectWorkflowInstance>> | null =
			null;
		const realStart: Start = async (type, payload, options) => {
			next = await introspectWorkflowInstance(workflow, options.id);
			await next.modify(async (m) => {
				await m.disableSleeps();
				await m.disableRetryDelays();
			});
			return startJob(type, payload, options);
		};
		const { requestedAt } = await request(user, input, realStart);

		expect(`account-deletion-${user.workspaceId}-${requestedAt}`).not.toBe(
			stray.id,
		);
		const instance = next as Awaited<
			ReturnType<typeof introspectWorkflowInstance>
		> | null;
		if (!instance) throw new Error("The next request started nothing");
		await instance.waitForStatus("complete");
		expect(await instance.getOutput()).toEqual({ ran: true });
		await instance[Symbol.asyncDispose]();
		expect(await userExists(user)).toBe(false);
		expect(await sessionCount(user)).toBe(0);
	});

	it("does not revoke sessions or log success when a concurrent failed start cleared the mark", async () => {
		const user = await users.create("race");
		const racingStart: Start = async (_type, _payload, options) => {
			await sql(
				"UPDATE workspace SET deletion_requested_at = NULL WHERE id = $1",
				[user.workspaceId],
			);
			return { id: options.id };
		};
		await expect(
			request(
				user,
				{ email: user.email, password: user.password },
				racingStart,
			),
		).rejects.toBeInstanceOf(DeletionStartFailedError);
		expect(await sessionCount(user)).toBe(1);
		expect(logged(errorLog).map((line) => line.msg)).toEqual([
			"account_deletion_mark_lost",
		]);
	});

	it("logs one account_deletion_requested line with the workspace id and requestedAt, and no secrets", async () => {
		const user = await users.create("log");
		const info = vi.spyOn(console, "log").mockImplementation(() => {});
		const { requestedAt } = await request(
			user,
			{ email: user.email, password: user.password },
			recordingStart([]),
		);
		const lines = logged(info).filter(
			(line) => line.msg === "account_deletion_requested",
		);
		expect(lines).toEqual([
			expect.objectContaining({
				level: "info",
				workspaceId: user.workspaceId,
				requestedAt,
			}),
		]);
		expect(JSON.stringify(lines)).not.toContain(user.email);
		expect(JSON.stringify(lines)).not.toContain(user.password);
	});
});
