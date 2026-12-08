import { useRef, useState } from "react";
import {
	canSubmitDeletion,
	DELETION_REQUEST_TIMEOUT_MS,
	deletionFailureMessage,
	PASSWORD_INCORRECT_MESSAGE,
	SUMMARY_FAILED_MESSAGE,
	withTimeout,
} from "../lib/deletion-form";
import {
	getAccountDeletionSummary,
	requestAccountDeletion,
} from "../server/account-deletion";
import { DeleteAccountView, type SummaryState } from "./delete-account-view";

/** The Delete account section body: the button, the confirmation dialog and the request. The password stays in component state only. */
export function DeleteAccount(props: { email: string }) {
	const [open, setOpen] = useState(false);
	const [summary, setSummary] = useState<SummaryState>({ status: "loading" });
	const [typedEmail, setTypedEmail] = useState("");
	const [password, setPassword] = useState("");
	const [pending, setPending] = useState(false);
	const [passwordError, setPasswordError] = useState<string | null>(null);
	const [formError, setFormError] = useState<string | null>(null);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const dialogRef = useRef<HTMLDialogElement | null>(null);

	async function loadSummary() {
		setSummary({ status: "loading" });
		try {
			const lines = await getAccountDeletionSummary();
			setSummary({ status: "ready", lines });
		} catch {
			setSummary({ status: "error", message: SUMMARY_FAILED_MESSAGE });
		}
	}

	function openDialog() {
		setTypedEmail("");
		setPassword("");
		setPasswordError(null);
		setFormError(null);
		setOpen(true);
		void loadSummary();
	}

	function cancel() {
		setOpen(false);
		setPassword("");
		triggerRef.current?.focus();
	}

	async function submit() {
		setPasswordError(null);
		setFormError(null);
		setPending(true);
		try {
			await withTimeout(
				requestAccountDeletion({ data: { email: typedEmail, password } }),
				DELETION_REQUEST_TIMEOUT_MS,
			);
			window.location.assign("/sign-in?notice=account-deleted");
		} catch (error) {
			const message = await deletionFailureMessage(error);
			if (message === PASSWORD_INCORRECT_MESSAGE) setPasswordError(message);
			else setFormError(message);
			setPending(false);
		}
	}

	return (
		<DeleteAccountView
			email={props.email}
			open={open}
			summary={summary}
			typedEmail={typedEmail}
			password={password}
			canSubmit={canSubmitDeletion(typedEmail, props.email, password)}
			pending={pending}
			passwordError={passwordError}
			formError={formError}
			triggerRef={triggerRef}
			dialogRef={dialogRef}
			onOpen={openDialog}
			onCancel={cancel}
			onRetrySummary={() => void loadSummary()}
			onTypedEmailChange={setTypedEmail}
			onPasswordChange={setPassword}
			onSubmit={() => void submit()}
		/>
	);
}
