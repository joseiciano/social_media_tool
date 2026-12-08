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
 * candidates are Buffer organizations (no platform) they are a radio list: the next step is added
 * with the Buffer provider.
 */
export function AccountPicker(props: {
	picker: PickerData;
	onDone: (message: PageMessage) => void;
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
			(done) => ({ created: done.created }),
			(failure: unknown) => ({ failure }),
		);
		if ("failure" in result) {
			setError(await chooseAccountsFailure(result.failure));
			setPending(false);
			return;
		}
		// Closing the picker changes the address, which reloads the page data with the new channels.
		props.onDone({
			kind: "ok",
			text:
				result.created === 1
					? "Account connected."
					: `${result.created} accounts connected.`,
		});
	}

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (checked.size > 0 && !organizations) void submit();
			}}
			className="space-y-4"
		>
			<fieldset className="space-y-2" aria-describedby={`${ids}-help`}>
				<legend className="text-sm font-medium">
					{organizations
						? "Choose an organization"
						: `Accounts to add to ${picker.profileName}`}
				</legend>
				<p id={`${ids}-help`} className={NOTE}>
					{organizations
						? "Pick one organization first."
						: "Check the accounts you want to add."}
				</p>
				{picker.candidates.map((candidate) => {
					const disabled = candidate.disabledReason !== null;
					const reasonId = `${ids}-${candidate.vendorChannelId}-reason`;
					const isChecked = checked.has(candidate.vendorChannelId);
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
					disabled={pending || checked.size === 0 || organizations}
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
