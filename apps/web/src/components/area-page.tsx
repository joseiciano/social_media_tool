import { EmptyState, type EmptyStateProps } from "./empty-state";

/** Heading plus the empty state; each area route renders one until its feature ticket fills it. */
export function AreaPage(props: { title: string; empty: EmptyStateProps }) {
	return (
		<>
			<h1 className="mb-6 text-2xl font-semibold">{props.title}</h1>
			<EmptyState {...props.empty} />
		</>
	);
}
