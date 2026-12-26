export function HistoryLoading() {
	return (
		<p role="status" className="text-sm text-slate-600 dark:text-slate-400">
			Loading history
		</p>
	);
}

export function HistoryFailed() {
	return (
		<p role="alert" className="text-sm text-red-800 dark:text-red-300">
			This history could not be loaded. Close the window and try again.
		</p>
	);
}
