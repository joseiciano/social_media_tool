import { Link } from "@tanstack/react-router";
import { Icon } from "./icon";

/** The "New post" link: sets the `compose` search value of the current page, so the composer opens and a reload keeps it. */
export function NewPostLink(props: { className: string; onOpen?: () => void }) {
	return (
		<Link
			to="."
			search={(prev) => ({ ...prev, compose: true as const })}
			onClick={props.onOpen}
			className={props.className}
		>
			<Icon name="plus" />
			New post
		</Link>
	);
}
