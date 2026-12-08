type NoticeProps = {
	kind: "error" | "ok";
	children: string;
};

/** Errors use role="alert", confirmations use role="status". */
export function Notice({ kind, children }: NoticeProps) {
	const style =
		kind === "error"
			? "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200"
			: "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100";
	return (
		<div
			role={kind === "error" ? "alert" : "status"}
			className={`mt-3 rounded-md p-3 text-sm ${style}`}
		>
			{children}
		</div>
	);
}
