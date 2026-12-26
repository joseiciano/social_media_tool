import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
	PROFILE_CREATED_MESSAGE,
	profileFailureMessage,
} from "../../lib/profile-form";
import { createProfile } from "../../server/profiles";
import type { PageMessage } from "../result-message";

const FIELD =
	"mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-950 dark:text-slate-100";
const PRIMARY =
	"rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60";
const SECONDARY =
	"rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800";

/** The inline "New profile" form. It calls `createProfile`, shows the error next to the field and says the result in the live region. */
export function NewProfileForm(props: {
	onClose: () => void;
	onMessage: (message: PageMessage) => void;
}) {
	const router = useRouter();
	const [name, setName] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const input = useRef<HTMLInputElement | null>(null);

	useEffect(() => {
		input.current?.focus();
	}, []);

	async function submit() {
		setError(null);
		setPending(true);
		try {
			const profile = await createProfile({ data: { name } });
			await router.invalidate();
			props.onMessage({
				kind: "ok",
				text: PROFILE_CREATED_MESSAGE(profile.name),
			});
			props.onClose();
		} catch (failure) {
			const text = await profileFailureMessage(failure);
			setError(text);
			props.onMessage({ kind: "error", text });
			setPending(false);
		}
	}

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") props.onClose();
			}}
			className="mb-6 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
		>
			<div>
				<label htmlFor="new-profile-name" className="block text-sm font-medium">
					Profile name
				</label>
				<input
					ref={input}
					id="new-profile-name"
					name="name"
					value={name}
					maxLength={40}
					onChange={(event) => setName(event.target.value)}
					aria-invalid={error ? true : undefined}
					aria-describedby={error ? "new-profile-error" : undefined}
					placeholder="For example: Gaming"
					className={FIELD}
				/>
			</div>
			<button type="submit" disabled={pending} className={PRIMARY}>
				Create profile
			</button>
			<button type="button" onClick={props.onClose} className={SECONDARY}>
				Cancel
			</button>
			{error ? (
				<p
					id="new-profile-error"
					className="w-full text-sm text-red-700 dark:text-red-300"
				>
					{error}
				</p>
			) : null}
		</form>
	);
}
