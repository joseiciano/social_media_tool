import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createAuth } from "@app/auth";
import { getDb, withStepDb } from "@app/db";
import { startJob } from "@app/jobs";
import { clearStubMail, createStubTransport } from "@app/mail";
import {
	createTestUsers,
	TEST_AUTH_ORIGIN,
	TEST_AUTH_SECRET,
	type TestUser,
} from "@app/testing";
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
	type AccountCleanup,
	registerAccountCleanup,
} from "./account-cleanup-registry";
import { accountDeletionJobId } from "./account-deletion-workflow";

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
const none = async () => [];
const unregister: (() => void)[] = [];

const add = (entry: AccountCleanup) => {
	unregister.push(registerAccountCleanup(entry));
};

beforeEach(() => {
	vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
	for (const remove of unregister.splice(0)) remove();
	clearStubMail();
	vi.restoreAllMocks();
});

afterAll(() => users.cleanup());

const sql = <T>(text: string, params: unknown[] = []) =>
	withStepDb(
		dbConfig,
		async () => (await getDb().query(text, params)).rows as T[],
	);

type Counts = Record<string, number>;

async function countRows(user: TestUser): Promise<Counts> {
	const one = async (text: string, param: string) =>
		Number((await sql<{ n: string }>(text, [param]))[0]?.n);
	return {
		workspace: await one(
			"SELECT count(*) AS n FROM workspace WHERE id = $1",
			user.workspaceId,
		),
		profile: await one(
			"SELECT count(*) AS n FROM profile WHERE workspace_id = $1",
			user.workspaceId,
		),
		user: await one(
			'SELECT count(*) AS n FROM "user" WHERE id = $1',
			user.userId,
		),
		session: await one(
			'SELECT count(*) AS n FROM session WHERE "userId" = $1',
			user.userId,
		),
		account: await one(
			'SELECT count(*) AS n FROM account WHERE "userId" = $1',
			user.userId,
		),
		resetRows: await one(
			"SELECT count(*) AS n FROM verification WHERE identifier LIKE 'reset-password:%' AND value = $1",
			user.userId,
		),
	};
}

/** A user who has a session, an account row, a profile and a password reset row. */
async function userWithReset(): Promise<TestUser> {
	const user = await users.create("doomed");
	await withStepDb(dbConfig, () =>
		createAuth({
			pool: getDb(),
			secret: TEST_AUTH_SECRET,
			baseURL: TEST_AUTH_ORIGIN,
			mail: createStubTransport(),
		}).api.requestPasswordReset({
			body: { email: user.email, redirectTo: "/reset-password" },
		}),
	);
	return user;
}

async function requestDeletion(user: TestUser): Promise<number> {
	const requestedAt = Date.now();
	await sql("UPDATE workspace SET deletion_requested_at = $2 WHERE id = $1", [
		user.workspaceId,
		new Date(requestedAt),
	]);
	return requestedAt;
}

/** Starts the job and waits for it to end. Returns the Workflow output (null when it errored). */
async function runDeletion(
	user: TestUser,
	requestedAt: number,
	options: { id?: string; expect?: "complete" | "errored" } = {},
): Promise<unknown> {
	const id = options.id ?? accountDeletionJobId(user.workspaceId, requestedAt);
	await using instance = await introspectWorkflowInstance(workflow, id);
	await instance.modify(async (m) => {
		await m.disableSleeps();
		await m.disableRetryDelays();
	});
	await startJob(
		"account-deletion",
		{ userId: user.userId, workspaceId: user.workspaceId, requestedAt },
		{ id },
	);
	await instance.waitForStatus(options.expect ?? "complete");
	return options.expect === "errored" ? null : await instance.getOutput();
}

describe("AccountDeletion Workflow", () => {
	it("runs the cleanups in phase order, retries a failing step, and leaves no row for the account", async () => {
		const calls: string[] = [];
		let flakyFailures = 2;
		const record = (label: string) => async (workspaceId: string) => {
			calls.push(`${label}:${workspaceId}`);
		};
		const user = await userWithReset();
		const w = user.workspaceId;
		add({
			name: "t-storage",
			summarize: none,
			phase: "storage",
			cleanup: record("storage"),
		});
		add({
			name: "t-revoke",
			summarize: none,
			phase: "revoke",
			cleanup: async (workspaceId) => {
				calls.push(`revoke:${workspaceId}`);
				if (flakyFailures-- > 0) throw new Error("revoke flaked");
			},
		});
		add({
			name: "t-vendor",
			summarize: none,
			phase: "vendor",
			cleanup: record("vendor"),
		});
		add({
			name: "t-stop",
			summarize: none,
			phase: "stop",
			cleanup: record("stop"),
		});

		expect(await countRows(user)).toEqual({
			workspace: 1,
			profile: 1,
			user: 1,
			session: 1,
			account: 1,
			resetRows: 1,
		});
		const requestedAt = await requestDeletion(user);
		const output = await runDeletion(user, requestedAt);

		expect(output).toEqual({ ran: true });
		expect(calls).toEqual([
			`stop:${w}`,
			`vendor:${w}`,
			`revoke:${w}`,
			`revoke:${w}`,
			`revoke:${w}`,
			`storage:${w}`,
		]);
		expect(await countRows(user)).toEqual({
			workspace: 0,
			profile: 0,
			user: 0,
			session: 0,
			account: 0,
			resetRows: 0,
		});
	});

	it("logs a vendor step that fails for good and goes on to the later phases and the user delete", async () => {
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		const calls: string[] = [];
		const user = await userWithReset();
		add({
			name: "t-broken-vendor",
			summarize: none,
			phase: "vendor",
			cleanup: async () => {
				calls.push("vendor");
				throw new Error("vendor is down");
			},
		});
		add({
			name: "t-storage",
			summarize: none,
			phase: "storage",
			cleanup: async () => {
				calls.push("storage");
			},
		});
		const requestedAt = await requestDeletion(user);
		const output = await runDeletion(user, requestedAt);

		expect(output).toEqual({ ran: true });
		expect(calls.filter((c) => c === "vendor")).toHaveLength(6);
		expect(calls.at(-1)).toBe("storage");
		const line = errorLog.mock.calls
			.map((call) => JSON.parse(String(call[0])))
			.find((entry) => entry.msg === "account_cleanup_vendor_failed");
		expect(line).toMatchObject({
			level: "error",
			workspaceId: user.workspaceId,
			cleanup: "t-broken-vendor",
			error: "vendor is down",
		});
		expect(Object.values(await countRows(user)).every((n) => n === 0)).toBe(
			true,
		);
	});

	it("ends errored and keeps the data when a non-vendor step fails for good; a later run finishes it", async () => {
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		let broken = true;
		const user = await userWithReset();
		add({
			name: "t-revoke",
			summarize: none,
			phase: "revoke",
			cleanup: async () => {
				if (broken) throw new Error("tokens cannot be revoked");
			},
		});
		const requestedAt = await requestDeletion(user);
		await runDeletion(user, requestedAt, { expect: "errored" });
		const failed = errorLog.mock.calls
			.map((call) => JSON.parse(String(call[0])))
			.filter((entry) => entry.msg === "account_deletion_failed");
		expect(failed).toHaveLength(1);
		expect(failed[0]).toMatchObject({
			level: "error",
			workspaceId: user.workspaceId,
			error: "tokens cannot be revoked",
		});
		expect((await countRows(user)).workspace).toBe(1);
		expect((await countRows(user)).user).toBe(1);

		broken = false;
		const second = await runDeletion(user, requestedAt, {
			id: `account-deletion-${user.workspaceId}-retry-1`,
		});
		expect(second).toEqual({ ran: true });
		expect(Object.values(await countRows(user)).every((n) => n === 0)).toBe(
			true,
		);
	});

	it("a second run after the deletion is harmless: it skips every step", async () => {
		const calls: string[] = [];
		const user = await users.create("twice");
		add({
			name: "t-stop",
			summarize: none,
			phase: "stop",
			cleanup: async () => {
				calls.push("stop");
			},
		});
		const requestedAt = await requestDeletion(user);
		await runDeletion(user, requestedAt);
		expect(calls).toEqual(["stop"]);

		const again = await runDeletion(user, requestedAt, {
			id: `account-deletion-${user.workspaceId}-retry-1`,
		});
		expect(again).toEqual({ ran: false });
		expect(calls).toEqual(["stop"]);
	});

	it("does nothing when the payload's requestedAt is not the one on the workspace", async () => {
		const calls: string[] = [];
		const user = await users.create("stale");
		add({
			name: "t-stop",
			summarize: none,
			phase: "stop",
			cleanup: async () => {
				calls.push("stop");
			},
		});
		const requestedAt = await requestDeletion(user);
		const stale = await runDeletion(user, requestedAt - 1000);
		expect(stale).toEqual({ ran: false });
		expect(calls).toEqual([]);
		expect((await countRows(user)).user).toBe(1);
	});

	it("does nothing while deletion was never requested", async () => {
		const user = await users.create("never");
		const run = await runDeletion(user, Date.now());
		expect(run).toEqual({ ran: false });
		expect((await countRows(user)).workspace).toBe(1);
	});
});
