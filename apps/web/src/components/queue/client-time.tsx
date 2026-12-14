import { useEffect, useState } from "react";
import { formatDateTime, formatTime } from "./queue-model";

/** True after the first browser render. Server HTML and the first client render match: no time text. */
export function useMounted(): boolean {
	const [mounted, setMounted] = useState(false);
	useEffect(() => setMounted(true), []);
	return mounted;
}

/**
 * A post's time in the browser's time zone. The server HTML holds the `<time>` element with its
 * `dateTime` and no text, so a server in another zone cannot cause a hydration mismatch.
 */
export function ClientTime(props: { iso: string; className?: string }) {
	const mounted = useMounted();
	return (
		<time dateTime={props.iso} className={props.className}>
			{mounted ? formatTime(props.iso) : null}
		</time>
	);
}

/** A date and time like "Mon, Dec 14, 12:00 PM" in the browser's zone; empty on the server render. */
export function ClientDateTime(props: { iso: string }) {
	const mounted = useMounted();
	return (
		<time dateTime={props.iso}>
			{mounted ? formatDateTime(props.iso) : null}
		</time>
	);
}
