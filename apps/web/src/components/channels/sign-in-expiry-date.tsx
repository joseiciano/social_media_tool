import { useEffect, useState } from "react";

const FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "medium" };

/**
 * A date in a `<time>` element. The server renders it in a fixed locale and zone, so the first
 * client render matches; then it switches to the user's own locale and time zone.
 */
export function SignInExpiryDate(props: { iso: string }) {
	const [text, setText] = useState(() =>
		new Date(props.iso).toLocaleDateString("en-US", {
			...FORMAT,
			timeZone: "UTC",
		}),
	);
	useEffect(() => {
		setText(new Date(props.iso).toLocaleDateString(undefined, FORMAT));
	}, [props.iso]);
	return <time dateTime={props.iso}>{text}</time>;
}
