import { useEffect, useState } from "react";

function formatEnd(expiresAt: string): string {
	return new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	}).format(new Date(expiresAt));
}

/**
 * The note on a card while a temporary public link exists for its video. The end time shows after
 * mount, in the browser's locale and time zone, so the server render and the first client render match.
 */
export function LinkNote(props: { label: string; expiresAt: string }) {
	const [end, setEnd] = useState<string | null>(null);
	useEffect(() => setEnd(formatEnd(props.expiresAt)), [props.expiresAt]);
	return (
		<p
			data-testid="link-note"
			className="mt-2 text-xs text-slate-600 dark:text-slate-400"
		>
			Temporary public link active for {props.label}. Deleted after the post
			goes out.{end ? ` At the latest ${end}.` : ""}
		</p>
	);
}
