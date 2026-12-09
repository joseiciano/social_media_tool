import { useEffect, useState } from "react";

const FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "medium" };

/**
 * A date in a `<time>` element. The server renders it in a fixed locale and zone, so the first
 * client render matches; then it switches to the user's own locale and time zone.
 */
export function SignInExpiryDate(props: { iso: string }) {
	const date = new Date(props.iso);
	const [text, setText] = useState(() =>
		date.toLocaleDateString("en-US", { ...FORMAT, timeZone: "UTC" }),
	);
	useEffect(() => {
		setText(date.toLocaleDateString(undefined, FORMAT));
	}, [date]);
	return <time dateTime={props.iso}>{text}</time>;
}
