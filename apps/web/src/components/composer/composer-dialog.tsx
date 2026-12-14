import {
	blockedSelectReason,
	EMPTY_OPTIONS_CHECK,
	initialValues,
	type OptionValue,
	type OptionValues,
	optionProblems,
	visibleFields,
	visibleValues,
} from "@app/scheduler/post-options-model";
import {
	keepPreviousData,
	useQueries,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
	checkComposer,
	checkPostOptions,
	getComposerData,
	getPostOptions,
	schedulePosts,
} from "../../server/posts";
import { SidePanel } from "../channels/side-panel";
import { DOT_CLASS } from "../media/profile-color";
import { AccountList } from "./account-list";
import {
	AccountOptions,
	BeforeSubmitNotices,
	fieldsOf,
	type OptionsLoadView,
} from "./account-options";
import { CheckList } from "./check-list";
import {
	type CheckLine,
	defaultWhen,
	instantOf,
	optionsSummary,
	scheduleState,
	timeProblem,
	type When,
} from "./composer-model";
import { scheduleFailureMessage } from "./schedule-failure";
import { VideoPicker } from "./video-picker";

const CHECK_DELAY_MS = 300;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const FIELD =
	"rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100";
const FOCUS =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";

function countGraphemes(text: string): number {
	let count = 0;
	for (const _ of GRAPHEMES.segment(text)) count += 1;
	return count;
}

function focusContent(): HTMLElement | null {
	return document.getElementById("content");
}

type Inputs = {
	profileId: string | null;
	videoId: string | null;
	channelIds: string[];
	caption: string;
};

function sameInputs(a: Inputs, b: Inputs): boolean {
	return (
		a.profileId === b.profileId &&
		a.videoId === b.videoId &&
		a.caption === b.caption &&
		a.channelIds.length === b.channelIds.length &&
		a.channelIds.every((id, index) => id === b.channelIds[index])
	);
}

function ComposerForm(props: {
	initialProfile: string | undefined;
	onClose: () => void;
	onScheduled: (count: number, profileId: string) => void;
}) {
	const queryClient = useQueryClient();
	const [submissionId] = useState(() => crypto.randomUUID());
	const [requested, setRequested] = useState(props.initialProfile);
	const [videoId, setVideoId] = useState<string | null>(null);
	const [channelIds, setChannelIds] = useState<string[]>([]);
	const [caption, setCaption] = useState("");
	const [when, setWhen] = useState<When>({ date: "", time: "" });
	const [now, setNow] = useState<Date | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [stored, setStored] = useState<Record<string, OptionValues>>({});
	const [touched, setTouched] = useState<Record<string, true>>({});

	useEffect(() => {
		const current = new Date();
		setWhen(defaultWhen(current));
		setNow(current);
	}, []);

	const composer = useQuery({
		queryKey: ["composer", requested ?? "first"],
		queryFn: () => getComposerData({ data: { profile: requested } }),
		placeholderData: keepPreviousData,
		staleTime: 0,
		gcTime: 0,
	});
	const loaded = composer.data !== undefined && !composer.isPlaceholderData;
	const profileId = loaded ? (composer.data?.profileId ?? null) : null;
	const profile = composer.data?.profiles.find((p) => p.id === profileId);
	const accounts = loaded ? (composer.data?.accounts ?? []) : [];
	const videos = loaded ? (composer.data?.videos ?? []) : [];
	const chosen = accounts.filter((a) => channelIds.includes(a.id));
	const chosenIds = chosen.map((a) => a.id);

	const current: Inputs = {
		profileId,
		videoId,
		channelIds: chosenIds,
		caption,
	};
	const [debounced, setDebounced] = useState<Inputs>(current);
	const currentKey = JSON.stringify(current);
	useEffect(() => {
		const timer = setTimeout(
			() => setDebounced(JSON.parse(currentKey) as Inputs),
			CHECK_DELAY_MS,
		);
		return () => clearTimeout(timer);
	}, [currentKey]);
	const settled = sameInputs(debounced, current);

	const checks = useQuery({
		queryKey: ["composer-check", debounced],
		queryFn: () =>
			checkComposer({
				data: {
					profileId: debounced.profileId ?? "",
					videoId: debounced.videoId,
					channelIds: debounced.channelIds,
					caption: debounced.caption,
				},
			}),
		enabled: debounced.profileId !== null && debounced.channelIds.length > 0,
		placeholderData: keepPreviousData,
		staleTime: 0,
		gcTime: 30_000,
	});
	const shown = checks.data ?? [];
	const lines: CheckLine[] | null =
		chosenIds.length === 0
			? []
			: settled &&
					checks.data &&
					!checks.isPlaceholderData &&
					!checks.isFetching
				? checks.data
				: null;
	const visibleLines = shown.filter((line) =>
		chosenIds.includes(line.channelId),
	);

	const loads = useQueries({
		queries: chosen.map((account) => ({
			queryKey: ["post-options", account.id],
			queryFn: () => getPostOptions({ data: { channelId: account.id } }),
			retry: false,
			staleTime: Number.POSITIVE_INFINITY,
			gcTime: 0,
			refetchOnWindowFocus: false,
		})),
	});
	const sections = chosen.map((account, index) => {
		const query = loads[index];
		const view: OptionsLoadView =
			!query || query.isFetching
				? { status: "loading" }
				: query.isError
					? { status: "failed" }
					: query.data
						? { status: "loaded", load: query.data }
						: { status: "loading" };
		const fields = fieldsOf(view);
		const values: OptionValues = {
			...initialValues(fields),
			...stored[account.id],
		};
		return {
			account,
			view,
			fields,
			values,
			retry: () => void query?.refetch(),
		};
	});
	const valuesKey = JSON.stringify(
		sections.map((section) => [section.account.id, section.values]),
	);
	const [debouncedValues, setDebouncedValues] = useState<
		Record<string, OptionValues>
	>({});
	useEffect(() => {
		const timer = setTimeout(() => {
			const pairs = JSON.parse(valuesKey) as [string, OptionValues][];
			setDebouncedValues(Object.fromEntries(pairs));
		}, CHECK_DELAY_MS);
		return () => clearTimeout(timer);
	}, [valuesKey]);
	const optionChecks = useQueries({
		queries: sections.map((section) => {
			const used = debouncedValues[section.account.id] ?? section.values;
			return {
				queryKey: [
					"post-options-check",
					section.account.id,
					JSON.stringify(section.fields),
					JSON.stringify(used),
				],
				queryFn: () =>
					checkPostOptions({
						data: {
							channelId: section.account.id,
							fields: section.fields,
							values: used,
						},
					}),
				enabled: section.fields.length > 0,
				placeholderData: keepPreviousData,
				staleTime: 0,
				gcTime: 30_000,
			};
		}),
	});
	const optionInputs = sections.map((section, index) => {
		const query = optionChecks[index];
		const used = debouncedValues[section.account.id] ?? section.values;
		const settled =
			JSON.stringify(used) === JSON.stringify(section.values) &&
			query?.data !== undefined &&
			!query.isPlaceholderData &&
			!query.isFetching;
		return {
			load:
				section.view.status === "loading"
					? null
					: section.view.status === "failed"
						? ("failed" as const)
						: section.view.load,
			values: section.values,
			check: settled ? (query?.data ?? null) : null,
		};
	});
	const optionsState = optionsSummary(optionInputs);

	const whenProblem = now === null ? null : timeProblem(when, now);
	const checkFailed = checks.isError && chosenIds.length > 0;
	const base = scheduleState({
		videoId,
		channelIds: chosenIds,
		lines,
		timeProblem: whenProblem,
		options: optionsState,
	});
	const state = checkFailed
		? {
				...base,
				enabled: false,
				reason: "Could not check the post. Try again.",
			}
		: base;

	const limits = chosen.flatMap((a) =>
		a.captionMaxLength === null ? [] : [`${a.handle} ${a.captionMaxLength}`],
	);

	const changeOption = (
		channelId: string,
		fieldId: string,
		value: OptionValue,
	) => {
		const section = sections.find((item) => item.account.id === channelId);
		if (!section) return;
		setStored((all) => ({
			...all,
			[channelId]: { ...section.values, ...all[channelId], [fieldId]: value },
		}));
		setTouched((all) => ({ ...all, [`${channelId}:${fieldId}`]: true }));
	};

	const pickProfile = (id: string) => {
		setRequested(id);
		setVideoId(null);
		setChannelIds([]);
		setError(null);
	};

	const submit = async () => {
		const instant = instantOf(when);
		const late = timeProblem(when, new Date());
		if (late) {
			setError(late);
			return;
		}
		if (!state.enabled || submitting || !instant || !profileId || !videoId) {
			return;
		}
		setSubmitting(true);
		setError(null);
		try {
			const result = await schedulePosts({
				data: {
					submissionId,
					profileId,
					videoId,
					targets: sections.map((section) => ({
						channelId: section.account.id,
						options: visibleValues(section.fields, section.values),
					})),
					caption,
					scheduledAt: instant.toISOString(),
				},
			});
			await queryClient.invalidateQueries({ queryKey: ["queue"] });
			props.onScheduled(result.postIds.length, profileId);
		} catch (cause) {
			setError(await scheduleFailureMessage(cause));
			setSubmitting(false);
		}
	};

	const profileCount = composer.data?.profiles.length ?? 0;
	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			{composer.isError && composer.data === undefined ? (
				<p role="alert" className="text-sm text-red-800 dark:text-red-300">
					The composer could not be loaded. Close this and try again.
				</p>
			) : null}
			{composer.data === undefined && !composer.isError ? (
				<p className="text-sm text-slate-600 dark:text-slate-400">Loading.</p>
			) : null}
			{composer.data ? (
				<>
					<fieldset className="m-0 min-w-0 border-0 p-0">
						<legend className="text-sm font-medium">Profile</legend>
						<div className="mt-2 flex flex-wrap gap-2">
							{composer.data.profiles.map((p) => (
								<label key={p.id} className="cursor-pointer">
									<input
										type="radio"
										name="profile"
										value={p.id}
										checked={
											(loaded
												? composer.data?.profileId
												: (requested ?? composer.data?.profileId)) === p.id
										}
										onChange={() => pickProfile(p.id)}
										className="peer sr-only"
									/>
									<span className="flex items-center gap-1.5 rounded-full border border-slate-300 px-3 py-1 text-sm peer-checked:border-slate-900 peer-checked:bg-slate-900 peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-600 dark:border-slate-600 dark:peer-checked:border-slate-100 dark:peer-checked:bg-slate-100 dark:peer-checked:text-slate-900">
										<span
											aria-hidden="true"
											className={`inline-block h-2 w-2 rounded-full ${DOT_CLASS[p.color]}`}
										/>
										{p.name}
									</span>
								</label>
							))}
						</div>
						{profileCount === 0 ? (
							<p className="mt-2 text-sm">Create a profile first.</p>
						) : null}
					</fieldset>
					<div className="mt-5 grid gap-6 md:grid-cols-2" aria-busy={!loaded}>
						<div className="min-w-0">
							{loaded && profile ? (
								<VideoPicker
									videos={videos}
									value={videoId}
									color={profile.color}
									onChange={setVideoId}
								/>
							) : null}
							<label
								htmlFor="composer-caption"
								className="mt-4 block text-sm font-medium"
							>
								Caption
							</label>
							<textarea
								id="composer-caption"
								name="caption"
								rows={5}
								maxLength={20000}
								value={caption}
								onChange={(event) => setCaption(event.currentTarget.value)}
								aria-describedby="composer-caption-help"
								className={`mt-1 w-full ${FIELD} ${FOCUS}`}
							/>
							<p
								id="composer-caption-help"
								className="mt-1 text-xs text-slate-600 dark:text-slate-400"
							>
								{countGraphemes(caption)} characters
								{limits.length > 0 ? `. Limit: ${limits.join(", ")}.` : "."}
							</p>
						</div>
						<div className="min-w-0">
							<AccountList
								accounts={accounts}
								chosen={chosenIds}
								onToggle={(id, checked) =>
									setChannelIds((ids) =>
										checked ? [...ids, id] : ids.filter((x) => x !== id),
									)
								}
							/>
							<CheckList accounts={accounts} lines={visibleLines} />
							{sections.map((section, index) => {
								const check = optionInputs[index]?.check;
								const latest = optionChecks[index]?.data ?? EMPTY_OPTIONS_CHECK;
								const shownCheck = check ?? {
									...latest,
									errors: {},
									general: [],
								};
								const problems = optionProblems(
									section.fields,
									section.values,
									shownCheck,
								);
								const errors: Record<string, string> = {};
								for (const field of visibleFields(
									section.fields,
									section.values,
								)) {
									const message = problems.errors[field.id];
									const value = section.values[field.id];
									const filled = value !== undefined && value !== "";
									if (
										message &&
										(filled || touched[`${section.account.id}:${field.id}`])
									) {
										errors[field.id] = message;
									}
								}
								const blocked = blockedSelectReason(
									section.fields,
									section.values,
									shownCheck,
								);
								return (
									<AccountOptions
										key={section.account.id}
										account={section.account}
										view={section.view}
										values={section.values}
										errors={errors}
										check={shownCheck}
										general={[
											...shownCheck.general,
											...(blocked ? [blocked] : []),
										]}
										onChange={(fieldId, value) =>
											changeOption(section.account.id, fieldId, value)
										}
										onRetry={section.retry}
									/>
								);
							})}
							<fieldset className="m-0 mt-4 min-w-0 border-0 p-0">
								<legend className="text-sm font-medium">When</legend>
								<div className="mt-2 flex gap-2">
									<label className="sr-only" htmlFor="composer-date">
										Date
									</label>
									<input
										id="composer-date"
										name="date"
										type="date"
										value={when.date}
										onChange={(event) =>
											setWhen({ ...when, date: event.currentTarget.value })
										}
										className={`min-w-0 flex-1 ${FIELD} ${FOCUS}`}
									/>
									<label className="sr-only" htmlFor="composer-time">
										Time
									</label>
									<input
										id="composer-time"
										name="time"
										type="time"
										value={when.time}
										onChange={(event) =>
											setWhen({ ...when, time: event.currentTarget.value })
										}
										className={`w-32 ${FIELD} ${FOCUS}`}
									/>
								</div>
								<p
									aria-live="polite"
									className="mt-1 min-h-4 text-xs text-red-800 dark:text-red-300"
								>
									{whenProblem}
								</p>
							</fieldset>
						</div>
					</div>
				</>
			) : null}
			<BeforeSubmitNotices
				groups={sections.map((section) => ({
					account: section.account,
					fields: visibleFields(section.fields, section.values),
				}))}
			/>
			{error ? (
				<p role="alert" className="mt-3 text-sm text-red-800 dark:text-red-300">
					{error}
				</p>
			) : null}
			<div className="mt-5 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-slate-200 pt-4 dark:border-slate-700">
				<p
					aria-live="polite"
					className="mr-auto text-xs text-slate-600 dark:text-slate-400"
				>
					{state.reason}
				</p>
				<button
					type="button"
					onClick={props.onClose}
					className={`rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 ${FOCUS}`}
				>
					Cancel
				</button>
				<button
					type="submit"
					disabled={!state.enabled || submitting}
					className={`rounded-md bg-indigo-700 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`}
				>
					Schedule
				</button>
			</div>
		</form>
	);
}

/**
 * The "New post" dialog, open while the `compose` search value is set. The form mounts when the dialog
 * opens and unmounts when it closes, so each open starts clean with its own `submissionId`.
 */
export function ComposerDialog(props: {
	open: boolean;
	initialProfile: string | undefined;
	onClose: () => void;
	onScheduled: (count: number, profileId: string) => void;
}) {
	return (
		<SidePanel
			open={props.open}
			title="New post"
			onClose={props.onClose}
			placement="center"
			wide
			fallbackFocus={focusContent}
		>
			<ComposerForm
				initialProfile={props.initialProfile}
				onClose={props.onClose}
				onScheduled={props.onScheduled}
			/>
		</SidePanel>
	);
}
