import type { When } from "./composer-model";

const FIELD =
	"rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100";
const FOCUS =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";

/**
 * The date and time inputs of the composer and of Reschedule: one fieldset, the problem line in an `aria-live`
 * region. `idPrefix` keeps the ids unique per use. The bounds check is `timeProblem` in `composer-model`.
 */
export function TimeFields(props: {
	idPrefix: string;
	legend: string;
	when: When;
	onChange: (when: When) => void;
	problem: string | null;
}) {
	const { idPrefix, when } = props;
	return (
		<fieldset className="m-0 mt-4 min-w-0 border-0 p-0">
			<legend className="text-sm font-medium">{props.legend}</legend>
			<div className="mt-2 flex gap-2">
				<label className="sr-only" htmlFor={`${idPrefix}-date`}>
					Date
				</label>
				<input
					id={`${idPrefix}-date`}
					name="date"
					type="date"
					value={when.date}
					onChange={(event) =>
						props.onChange({ ...when, date: event.currentTarget.value })
					}
					className={`min-w-0 flex-1 ${FIELD} ${FOCUS}`}
				/>
				<label className="sr-only" htmlFor={`${idPrefix}-time`}>
					Time
				</label>
				<input
					id={`${idPrefix}-time`}
					name="time"
					type="time"
					value={when.time}
					onChange={(event) =>
						props.onChange({ ...when, time: event.currentTarget.value })
					}
					className={`w-32 ${FIELD} ${FOCUS}`}
				/>
			</div>
			<p
				aria-live="polite"
				className="mt-1 min-h-4 text-xs text-red-800 dark:text-red-300"
			>
				{props.problem}
			</p>
		</fieldset>
	);
}
