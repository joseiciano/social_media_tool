# @app/jobs

Jobs run on Cloudflare Workflows. The Postgres row of the owning module decides whether a job still runs. A Workflow instance is only a timer.

## Define a job

```ts
export const sendReminderJob = defineJob({
	type: "send-reminder",
	schema: z.object({
		workspaceId: z.uuid(),
		reminderId: z.string(),
		version: z.number().int(),
	}),
	// The workspace the job works for. Server code writes it into the payload, never the client.
	workspaceIdOf: (payload) => payload.workspaceId,
	// Runs as a step after the runAt sleep. Return false to complete without `run`.
	isCurrent: async (payload, ctx) => rowIsCurrent(payload, ctx),
	run: async (payload, ctx) => {
		await ctx.step("send", async () => sendReminder(payload));
	},
});
```

`defineJob` fills the schema registry when it runs. Every Worker that calls `startJob` for a type must import the module that defines it, or `startJob` throws `JobUnknownTypeError`. The Web Worker therefore imports each job definition it starts. A job type also needs a Workflow binding named `<TYPE>_WORKFLOW` (`send-reminder` becomes `SEND_REMINDER_WORKFLOW`).

## Row-as-truth helpers

Each module owns its table. The helpers know no table: the caller passes the row write and its undo.

| Action     | Call                                                                   | Order                                                                   |
| ---------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Schedule   | `scheduleJob({ type, id, payload, runAt, writeRow, undoRow })`         | insert row, then start                                                  |
| Cancel     | `cancelScheduledJob({ type, id, updateRow })`                          | update row, then `cancelJob` (a failed terminate is logged and ignored) |
| Reschedule | `rescheduleJob({ ... })` with `id: versionedJobId(baseId, newVersion)` | update row with the new version, then start a new instance              |

Both helpers check the id, payload, `runAt` and Workflow binding (`validateStart`) before they call `writeRow`, so a caller bug writes nothing. `rescheduleJob` builds the id as `<baseId>-v<version>`; `versionedJobId` throws `JobInvalidIdError` for a version that is not a non-negative integer or a result longer than 100 characters. Reusing a version that already has an instance throws `JobAlreadyExistsError` and undoes the row change, so give each reschedule a new version. `cancelScheduledJob` returns `not_found` when no instance exists, after it updates the row.

If the start fails, `undoRow` runs and the start error is rethrown. If `undoRow` also fails, both errors are logged as `job_undo_failed` with the job id, and the start error is still rethrown.

The payload carries the version. `isCurrent` compares it to the row, so an old instance that wakes after a reschedule or cancel completes without running `run`. The `defineJob` wrapper also checks `workspaceIdOf(payload)` before it calls your `isCurrent`: it completes the job without `run` when that workspace has `deletion_requested_at` set or the workspace row is gone. `workspaceIdOf` is required. Only `AccountDeletion` (and the workspace-less `noop` dev job) pass `EXEMPT_FROM_DELETION_RULE` instead.

### Example

```ts
const baseId = `reminder-${reminder.id}`;

// Schedule
await scheduleJob({
	type: "send-reminder",
	id: versionedJobId(baseId, 1),
	payload: { reminderId: reminder.id, version: 1 },
	runAt,
	writeRow: () => insertReminder(reminder, 1, runAt),
	undoRow: () => deleteReminder(reminder.id),
});

// Cancel
await cancelScheduledJob({
	type: "send-reminder",
	id: versionedJobId(baseId, 1),
	updateRow: () => markReminderCancelled(reminder.id),
});

// Reschedule to version 2
await rescheduleJob({
	type: "send-reminder",
	baseId,
	version: 2,
	payload: { reminderId: reminder.id, version: 2 },
	runAt: newRunAt,
	writeRow: () => setReminderVersion(reminder.id, 2, newRunAt),
	undoRow: () => setReminderVersion(reminder.id, 1, runAt),
});
```

## Sleep between steps

`ctx.sleep(name, duration)` calls the Workflow's `step.sleep`. The instance waits without holding a Worker. A number is milliseconds; a string reads like `"30 seconds"`. Call it between steps, never inside a step callback, and keep the name the same on every replay.
