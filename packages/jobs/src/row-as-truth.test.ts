import { introspectWorkflowInstance } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getDb, withStepDb } from "@app/db";
import { createTestUsers } from "@app/testing";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { holdRowJob, rowJobRuns } from "../../../apps/jobs/test/test-worker";
import {
	JobAlreadyExistsError,
	JobBindingMissingError,
	JobInvalidIdError,
	JobInvalidPayloadError,
	JobUnknownTypeError,
} from "./errors";
import { getJobStatus } from "./get-job-status";
import {
	cancelScheduledJob,
	rescheduleJob,
	scheduleJob,
	versionedJobId,
} from "./row-as-truth";
import { startJob } from "./start-job";

const bindings = env as unknown as Record<string, Workflow>;
const dbConfig = {
	connectionString: env.DATABASE_URL,
	wsProxy: env.DB_WS_PROXY,
};
const sql = <T>(text: string, params: unknown[] = []) =>
	withStepDb(
		dbConfig,
		async () => (await getDb().query(text, params)).rows as T[],
	);
const exec = async (text: string, params: unknown[] = []) => {
	await sql(text, params);
};

const rowBinding = (): Workflow => {
	const workflow = bindings.ROW_JOB_WORKFLOW;
	if (!workflow) throw new Error("ROW_JOB_WORKFLOW binding missing");
	return workflow;
};
const newRowId = () => `row-${crypto.randomUUID()}`;
const runsFor = (rowId: string) => rowJobRuns.filter((r) => r.rowId === rowId);
const inOneHour = () => new Date(Date.now() + 3_600_000);
let live = "";
const payloadFor = (rowId: string, version: number) => ({
	workspaceId: live,
	rowId,
	version,
});

/**
 * Watches an instance with sleeps disabled and, when `held`, keeps its wake-up (the `isCurrent` step)
 * closed until `release()`. The test changes the row while the wake-up is held, so no real clock decides the order.
 */
async function watch(id: string, options: { held?: boolean } = {}) {
	const instance = await introspectWorkflowInstance(rowBinding(), id);
	await instance.modify(async (m) => {
		await m.disableSleeps();
	});
	const release = options.held ? holdRowJob(id) : () => {};
	return { instance, release };
}

const insertRow = (rowId: string, version: number) => () =>
	exec(
		"INSERT INTO row_job_probe (id, version, cancelled) VALUES ($1, $2, false)",
		[rowId, version],
	);
const deleteRow = (rowId: string) => () =>
	exec("DELETE FROM row_job_probe WHERE id = $1", [rowId]);
const setVersion = (rowId: string, version: number) => () =>
	exec("UPDATE row_job_probe SET version = $2 WHERE id = $1", [rowId, version]);
const markCancelled = (rowId: string) => () =>
	exec("UPDATE row_job_probe SET cancelled = true WHERE id = $1", [rowId]);
const readRow = async (rowId: string) =>
	(
		await sql<{ version: number; cancelled: boolean }>(
			"SELECT version, cancelled FROM row_job_probe WHERE id = $1",
			[rowId],
		)
	)[0];

const users = createTestUsers({
	DATABASE_URL: env.DATABASE_URL,
	DB_WS_PROXY: env.DB_WS_PROXY,
});

// The table stays between runs: a late instance of another test file must never find it missing.
beforeAll(async () => {
	live = (await users.create("row-jobs")).workspaceId;
	await exec(
		"CREATE TABLE IF NOT EXISTS row_job_probe (id text PRIMARY KEY, version integer NOT NULL, cancelled boolean NOT NULL DEFAULT false)",
	);
});

afterAll(async () => {
	await users.cleanup();
	await exec("DELETE FROM row_job_probe WHERE id LIKE 'row-%'");
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("row-as-truth jobs", () => {
	it("runs the work step once when the row is current", async () => {
		const rowId = newRowId();
		const id = versionedJobId(rowId, 1);
		const { instance } = await watch(id);
		await using _ = instance;
		await scheduleJob({
			type: "row-job",
			id,
			payload: payloadFor(rowId, 1),
			runAt: inOneHour(),
			writeRow: insertRow(rowId, 1),
			undoRow: deleteRow(rowId),
		});
		await instance.waitForStatus("complete");
		expect(runsFor(rowId)).toHaveLength(1);
		expect(await instance.getOutput()).toEqual({ ran: true });
	});

	it("completes a job whose row is cancelled before the wake-up without running the work step", async () => {
		const rowId = newRowId();
		const id = versionedJobId(rowId, 1);
		await insertRow(rowId, 1)();
		await markCancelled(rowId)();
		expect(await readRow(rowId)).toEqual({ version: 1, cancelled: true });
		const { instance, release } = await watch(id, { held: true });
		await using _ = instance;
		await startJob("row-job", payloadFor(rowId, 1), { id, runAt: inOneHour() });
		release();
		await instance.waitForStatus("complete");
		expect(runsFor(rowId)).toHaveLength(0);
		expect(await instance.getOutput()).toEqual({ ran: false });
	});

	it("completes a live instance without work when its row is cancelled and no terminate happened", async () => {
		const rowId = newRowId();
		const id = versionedJobId(rowId, 1);
		const { instance, release } = await watch(id, { held: true });
		await using _ = instance;
		await scheduleJob({
			type: "row-job",
			id,
			payload: payloadFor(rowId, 1),
			runAt: inOneHour(),
			writeRow: insertRow(rowId, 1),
			undoRow: deleteRow(rowId),
		});
		await markCancelled(rowId)();
		release();
		await instance.waitForStatus("complete");
		expect(runsFor(rowId)).toHaveLength(0);
		expect(await instance.getOutput()).toEqual({ ran: false });
	});

	it("cancel updates the row, then terminates the instance", async () => {
		const rowId = newRowId();
		const id = versionedJobId(rowId, 1);
		await using instance = await introspectWorkflowInstance(rowBinding(), id);
		await scheduleJob({
			type: "row-job",
			id,
			payload: payloadFor(rowId, 1),
			runAt: inOneHour(),
			writeRow: insertRow(rowId, 1),
			undoRow: deleteRow(rowId),
		});
		const result = await cancelScheduledJob({
			type: "row-job",
			id,
			updateRow: markCancelled(rowId),
		});
		expect(result.status).toBe("terminated");
		await instance.waitForStatus("terminated");
		expect((await readRow(rowId))?.cancelled).toBe(true);
		expect(runsFor(rowId)).toHaveLength(0);
	});

	it("cancel on an id with no instance still updates the row and returns not_found", async () => {
		const rowId = newRowId();
		await insertRow(rowId, 1)();
		const result = await cancelScheduledJob({
			type: "row-job",
			id: versionedJobId(rowId, 1),
			updateRow: markCancelled(rowId),
		});
		expect(result).toEqual({ status: "not_found", error: null });
		expect((await readRow(rowId))?.cancelled).toBe(true);
	});

	it("reschedule: the old instance completes without work, the new one runs once", async () => {
		const rowId = newRowId();
		const oldId = versionedJobId(rowId, 1);
		const newId = versionedJobId(rowId, 2);
		const old = await watch(oldId, { held: true });
		const next = await watch(newId, { held: true });
		await using _old = old.instance;
		await using _next = next.instance;
		await scheduleJob({
			type: "row-job",
			id: oldId,
			payload: payloadFor(rowId, 1),
			runAt: inOneHour(),
			writeRow: insertRow(rowId, 1),
			undoRow: deleteRow(rowId),
		});
		const started = await rescheduleJob({
			type: "row-job",
			baseId: rowId,
			version: 2,
			payload: payloadFor(rowId, 2),
			runAt: inOneHour(),
			writeRow: setVersion(rowId, 2),
			undoRow: setVersion(rowId, 1),
		});
		expect(started.id).toBe(newId);
		old.release();
		next.release();
		await old.instance.waitForStatus("complete");
		await next.instance.waitForStatus("complete");
		expect(await old.instance.getOutput()).toEqual({ ran: false });
		expect(await next.instance.getOutput()).toEqual({ ran: true });
		expect(runsFor(rowId)).toEqual([{ jobId: newId, rowId, version: 2 }]);
	});

	it("undoes a schedule whose start fails and rethrows the start error", async () => {
		const rowId = newRowId();
		const id = versionedJobId(rowId, 1);
		const { instance, release } = await watch(id, { held: true });
		await using _ = instance;
		await startJob("row-job", payloadFor(rowId, 1), { id, runAt: inOneHour() });
		await expect(
			scheduleJob({
				type: "row-job",
				id,
				payload: payloadFor(rowId, 1),
				writeRow: insertRow(rowId, 1),
				undoRow: deleteRow(rowId),
			}),
		).rejects.toBeInstanceOf(JobAlreadyExistsError);
		expect(await readRow(rowId)).toBeUndefined();
		release();
		await instance.waitForStatus("complete");
	});

	it("restores the old version when a reschedule start fails, and the old instance runs once", async () => {
		const rowId = newRowId();
		const oldId = versionedJobId(rowId, 1);
		const { instance, release } = await watch(oldId, { held: true });
		await using _ = instance;
		await scheduleJob({
			type: "row-job",
			id: oldId,
			payload: payloadFor(rowId, 1),
			runAt: inOneHour(),
			writeRow: insertRow(rowId, 1),
			undoRow: deleteRow(rowId),
		});
		await expect(
			rescheduleJob({
				type: "row-job",
				baseId: rowId,
				version: 1,
				payload: payloadFor(rowId, 1),
				writeRow: setVersion(rowId, 2),
				undoRow: setVersion(rowId, 1),
			}),
		).rejects.toBeInstanceOf(JobAlreadyExistsError);
		expect((await readRow(rowId))?.version).toBe(1);
		release();
		await instance.waitForStatus("complete");
		expect(runsFor(rowId)).toEqual([{ jobId: oldId, rowId, version: 1 }]);
	});

	it("logs both errors with the job id when the start and the undo both fail", async () => {
		const rowId = newRowId();
		const id = versionedJobId(rowId, 1);
		const { instance, release } = await watch(id, { held: true });
		await using _ = instance;
		await startJob("row-job", payloadFor(rowId, 1), { id, runAt: inOneHour() });
		const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(
			scheduleJob({
				type: "row-job",
				id,
				payload: payloadFor(rowId, 1),
				writeRow: async () => {},
				undoRow: async () => {
					throw new Error("undo boom");
				},
			}),
		).rejects.toBeInstanceOf(JobAlreadyExistsError);
		const line = JSON.parse(String(errorLog.mock.calls[0]?.[0]));
		expect(line).toMatchObject({
			level: "error",
			msg: "job_undo_failed",
			jobId: id,
			undoError: "undo boom",
		});
		expect(line.startError).toContain(id);
		release();
		await instance.waitForStatus("complete");
	});

	it("does not start an instance when the row write fails", async () => {
		const id = versionedJobId(newRowId(), 1);
		await expect(
			scheduleJob({
				type: "row-job",
				id,
				payload: payloadFor("x", 1),
				writeRow: async () => {
					throw new Error("write boom");
				},
				undoRow: async () => {},
			}),
		).rejects.toThrow("write boom");
		expect((await getJobStatus("row-job", id)).status).toBe("not_found");
	});

	describe("rejects bad start inputs before it writes the row", () => {
		const cases: [
			string,
			Parameters<typeof scheduleJob>[0]["type"],
			string,
			unknown,
			unknown,
		][] = [
			[
				"invalid id",
				"row-job",
				"bad id!",
				payloadFor("x", 1),
				JobInvalidIdError,
			],
			[
				"invalid payload",
				"row-job",
				"ok-id",
				{ rowId: 1 },
				JobInvalidPayloadError,
			],
			["unknown type", "no-such-job", "ok-id", {}, JobUnknownTypeError],
		];
		it.each(cases)("%s", async (_name, type, id, payload, errorClass) => {
			const writeRow = vi.fn(async () => {});
			const undoRow = vi.fn(async () => {});
			await expect(
				scheduleJob({ type, id, payload, writeRow, undoRow }),
			).rejects.toBeInstanceOf(errorClass as new () => Error);
			expect(writeRow).not.toHaveBeenCalled();
			expect(undoRow).not.toHaveBeenCalled();
		});

		it("missing binding", async () => {
			const writeRow = vi.fn(async () => {});
			const { defineJob } = await import("./define-job");
			const { z } = await import("zod");
			defineJob({
				type: "unbound-row-job",
				schema: z.object({}),
				workspaceIdOf: () => "unused",
				isCurrent: async () => true,
				run: async () => {},
			});
			await expect(
				scheduleJob({
					type: "unbound-row-job",
					id: "ok-id",
					payload: {},
					writeRow,
					undoRow: async () => {},
				}),
			).rejects.toBeInstanceOf(JobBindingMissingError);
			expect(writeRow).not.toHaveBeenCalled();
		});
	});
});

describe("versionedJobId", () => {
	it("joins the base id and the version", () => {
		expect(versionedJobId("job", 3)).toBe("job-v3");
		expect(versionedJobId("job", 0)).toBe("job-v0");
	});

	it("accepts a 100 character result and rejects 101", () => {
		expect(versionedJobId("a".repeat(97), 1)).toHaveLength(100);
		expect(() => versionedJobId("a".repeat(98), 1)).toThrow(JobInvalidIdError);
	});

	it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
		"rejects version %s",
		(version) => {
			expect(() => versionedJobId("job", version)).toThrow(JobInvalidIdError);
		},
	);

	it("rejects a base id that makes an invalid job id", () => {
		expect(() => versionedJobId("bad id", 1)).toThrow(JobInvalidIdError);
	});
});
