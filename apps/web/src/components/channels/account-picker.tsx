import { useId, useState } from "react";
import { z } from "zod";
import { chooseAccounts, type PickerData } from "../../server/channels";
import type { PageMessage } from "../result-message";
import { PlatformBadge } from "./platform-badge";

const NOTE = "text-xs text-slate-600 dark:text-slate-400";
const PRIMARY =
	"rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-700 dark:disabled:bg-slate-800 dark:disabled:text-slate-300";
const SECONDARY =
	"rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800";

export function addAccountsLabel(count: number): string {
	if (count === 0) return "Add accounts";
	return count === 1 ? "Add 1 account" : `Add ${count} accounts`;
}

/**
 * The account picker body, for the shared side panel. Each account the sign-in returned is a check
 * box; an account the vendor marks as unavailable shows its reason and cannot be checked. When the
 * candidates are Buffer organizations (no platform) they are a radio list and "Continue" opens
 * the next picker with that organization's Buffer channels (`onNext`). A Buffer channel pick
 * cannot go past the channels the Buffer plan still has.
 */
export function AccountPicker(props: {
	picker: PickerData;
	onDone: (message: PageMessage) => void;
	onNext: (choiceId: string) => void;
	onCancel: () => void;
}) {
	const { picker } = props;
	const ids = useId();
	const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const organizations = picker.candidates.every(
		(candidate) => candidate.platform === null,
	);
	const remaining = picker.bufferRemaining;
	const full =
		remaining !== null && !organizations && checked.size >= remaining;

	function toggle(id: string) {
		setChecked((current) => {
			const next = new Set(organizations ? [] : current);
			if (current.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}

	async function submit() {
		setError(null);
		setPending(true);
		const result = await chooseAccounts({
			data: { choiceId: picker.id, vendorChannelIds: [...checked] },
		}).then(
			(done) => ({ done }),
			(failure: unknown) => ({ failure }),
		);
		if ("failure" in result) {
			setError(await chooseAccountsFailure(result.failure));
			setPending(false);
			return;
		}
		const { created, next, code } = result.done;
		if (organizations) {
			if (next) {
				props.onNext(next);
				return;
			}
			setError(
				code === "already_connected"
					? "Every channel of this organization is already connected."
					: code === "failed"
						? "Buffer channels could not be read. Close this panel and choose Through Buffer again."
						: "This organization has no channel to add.",
			);
			setPending(false);
			return;
		}
		// Closing the picker changes the address, which reloads the page data with the new channels.
		const through = picker.viaBuffer ? " through Buffer" : "";
		props.onDone({
			kind: "ok",
			text:
				created === 1
					? `Account connected${through}.`
					: `${created} accounts connected${through}.`,
		});
	}

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (checked.size > 0) void submit();
			}}
			className="space-y-4"
		>
			<fieldset className="space-y-2" aria-describedby={`${ids}-help`}>
				<legend className="text-sm font-medium">
					{organizations
						? "Choose an organization"
						: picker.viaBuffer
							? `Buffer channels to add to ${picker.profileName}`
							: `Accounts to add to ${picker.profileName}`}
				</legend>
				<p id={`${ids}-help`} className={NOTE}>
					{organizations
						? "Pick one Buffer organization first."
						: picker.viaBuffer
							? `Check the Buffer channels you want to add.${remaining === null ? "" : ` ${remaining} of your Buffer channels ${remaining === 1 ? "is" : "are"} free.`}`
							: "Check the accounts you want to add."}
				</p>
				{picker.candidates.map((candidate) => {
					const isChecked = checked.has(candidate.vendorChannelId);
					const disabled =
						candidate.disabledReason !== null || (full && !isChecked);
					const reasonId = `${ids}-${candidate.vendorChannelId}-reason`;
					return (
						<label
							key={candidate.vendorChannelId}
							className={`flex items-start gap-3 rounded-lg border p-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-indigo-600 ${isChecked ? "border-indigo-600 ring-1 ring-indigo-600" : "border-slate-300 dark:border-slate-600"} ${disabled ? "cursor-not-allowed bg-slate-50 dark:bg-slate-950" : "cursor-pointer hover:border-indigo-500"}`}
						>
							<input
								type={organizations ? "radio" : "checkbox"}
								name={`${ids}-account`}
								value={candidate.vendorChannelId}
								checked={isChecked}
								disabled={disabled}
								onChange={() => toggle(candidate.vendorChannelId)}
								aria-describedby={disabled ? reasonId : undefined}
								className="mt-1 h-4 w-4 accent-indigo-600"
							/>
							{candidate.platform ? (
								<PlatformBadge platform={candidate.platform} size="sm" />
							) : null}
							<span className="min-w-0">
								<span className="block text-sm font-medium">
									{candidate.displayName}
								</span>
								<span className={`block ${NOTE}`}>{candidate.handle}</span>
								{candidate.disabledReason ? (
									<span
										id={reasonId}
										className="mt-1 block text-xs font-medium text-amber-900 dark:text-amber-200"
									>
										Cannot be added: {candidate.disabledReason}
									</span>
								) : null}
							</span>
						</label>
					);
				})}
			</fieldset>
			{error ? (
				<p
					role="alert"
					className="rounded-md bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200"
				>
					{error}
				</p>
			) : null}
			<div className="flex flex-wrap gap-2">
				<button
					type="submit"
					disabled={pending || checked.size === 0}
					className={PRIMARY}
				>
					{organizations ? "Continue" : addAccountsLabel(checked.size)}
				</button>
				<button type="button" onClick={props.onCancel} className={SECONDARY}>
					Cancel
				</button>
			</div>
		</form>
	);
}

async function chooseAccountsFailure(failure: unknown): Promise<string> {
	const code = await errorCodeOf(failure);
	switch (code) {
		case "CHOICE_NOT_FOUND":
			return "This list of accounts has expired or was already used. Connect again.";
		case "BUFFER_LIMIT_REACHED":
			return "Buffer is not available: all your Buffer channels are in use.";
		case "VENDOR_ERROR":
			return "Buffer did not accept the request. Try again.";
		case "DUPLICATE_CHANNEL":
			return "One of these accounts is already connected. Close this panel and try again.";
		default:
			return "The accounts could not be added. Try again.";
	}
}

const ErrorBody = z.object({ error: z.object({ code: z.string() }) });

async function errorCodeOf(error: unknown): Promise<string | null> {
	try {
		const raw =
			error instanceof Response
				? await error.json()
				: error instanceof Error
					? JSON.parse(error.message)
					: null;
		const parsed = ErrorBody.safeParse(raw);
		return parsed.success ? parsed.data.error.code : null;
	} catch {
		return null;
	}
}
