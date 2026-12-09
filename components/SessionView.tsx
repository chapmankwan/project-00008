"use client";

import { useEffect, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
	db,
	addSessionSet,
	addExerciseToSession,
	deleteSessionSet,
	finishSession,
	patch,
	removeExerciseFromSession,
	removeSession,
	replaceSessionExercise,
	type SessionSet,
} from "@/lib/db";
import { SET_TYPE_SHORT_LABELS } from "@/lib/set-types";
import { acceptanceBtn, btn, baseBtn, Num, refusalBtn } from "./ui";
import { SwipeToDelete } from "./swipe-to-delete";
import clsx from "clsx";
import { EllipsisVerticalIcon } from "@/app/icons";
import { AddExercisesSheet, ExerciseActionsSheet, SettingSetTypeSheet, Sheet } from "@/components";

type RestTimerState = {
	durationSecondsByExercise: Record<string, number>;
	activeTimer: { exerciseId: string | null; endsAt: number } | null;
};

const REST_TIMER_OFF: RestTimerState = { durationSecondsByExercise: {}, activeTimer: null };
const REST_TIMER_MAX_SECONDS = 5 * 60;
const REST_TIMER_STEP_SECONDS = 5;
const REST_TIMER_ROW_HEIGHT = 44;
const REST_TIMER_OPTIONS = [
	0,
	...Array.from(
		{ length: (REST_TIMER_MAX_SECONDS - 10) / REST_TIMER_STEP_SECONDS + 1 },
		(_, index) => 10 + index * REST_TIMER_STEP_SECONDS,
	),
];

function isRestDuration(value: unknown): value is number {
	return value === 0
		|| (typeof value === "number"
			&& Number.isInteger(value)
			&& value >= 10
			&& value <= REST_TIMER_MAX_SECONDS
			&& (value - 10) % 5 === 0);
}

function isRestTimerState(value: unknown): value is RestTimerState {
	if (!value || typeof value !== "object") return false;
	const state = value as Record<string, unknown>;
	const durations = state.durationSecondsByExercise;
	const activeTimer = state.activeTimer;
	const validActiveTimer = activeTimer === null
		|| (typeof activeTimer === "object"
			&& activeTimer !== null
			&& "exerciseId" in activeTimer
			&& "endsAt" in activeTimer
			&& (activeTimer.exerciseId === null || typeof activeTimer.exerciseId === "string")
			&& typeof activeTimer.endsAt === "number"
			&& Number.isFinite(activeTimer.endsAt));
	return Boolean(
		durations
		&& typeof durations === "object"
		&& !Array.isArray(durations)
		&& Object.values(durations).every(isRestDuration)
		&& validActiveTimer,
	);
}

function parseRestTimerState(value: unknown): RestTimerState | null {
	if (isRestTimerState(value)) return value;
	if (!value || typeof value !== "object") return null;

	const previous = value as Record<string, unknown>;
	if (!isRestDuration(previous.durationSeconds)) return null;
	if (previous.endsAt !== null && (typeof previous.endsAt !== "number" || !Number.isFinite(previous.endsAt))) return null;

	return {
		durationSecondsByExercise: previous.durationSeconds === 0 ? {} : { "*": previous.durationSeconds },
		activeTimer: previous.endsAt === null ? null : { exerciseId: null, endsAt: previous.endsAt },
	};
}

function getRestDuration(state: RestTimerState, exerciseId: string) {
	return state.durationSecondsByExercise[exerciseId] ?? state.durationSecondsByExercise["*"] ?? 0;
}

function formatRestDuration(seconds: number) {
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds % 60;
	if (minutes === 0) return `${seconds}s`;
	return remainingSeconds === 0 ? `${minutes}m` : `${minutes}m ${remainingSeconds}s`;
}

function formatRestCountdown(seconds: number) {
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds % 60;
	return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function RestDurationPicker({ durationSeconds, onChange }: {
	durationSeconds: number;
	onChange: (seconds: number) => void;
}) {
	const pickerRef = useRef<HTMLDivElement>(null);
	const selectedIndex = Math.max(0, REST_TIMER_OPTIONS.indexOf(durationSeconds));

	useEffect(() => {
		pickerRef.current?.scrollTo({ top: selectedIndex * REST_TIMER_ROW_HEIGHT });
	}, []);

	function selectIndex(index: number) {
		const nextIndex = Math.max(0, Math.min(REST_TIMER_OPTIONS.length - 1, index));
		onChange(REST_TIMER_OPTIONS[nextIndex]);
		pickerRef.current?.scrollTo({
			top: nextIndex * REST_TIMER_ROW_HEIGHT,
			behavior: "smooth",
		});
	}

	return (
		<div className="space-y-2">
			<p className="text-sm text-mono-300">Choose rest duration</p>
			<div className="relative h-[220px] overflow-hidden">
				<div aria-hidden="true" className="pointer-events-none absolute inset-x-2 top-1/2 z-10 h-11 -translate-y-1/2 rounded-lg border border-lavender-400/40 bg-mono-700/60" />
				<div
					ref={pickerRef}
					role="listbox"
					aria-label="Rest timer duration"
					aria-activedescendant={`rest-duration-${durationSeconds}`}
					tabIndex={0}
					onScroll={(event) => {
						const index = Math.round(event.currentTarget.scrollTop / REST_TIMER_ROW_HEIGHT);
						const nextDuration = REST_TIMER_OPTIONS[index];
						if (nextDuration !== undefined && nextDuration !== durationSeconds) onChange(nextDuration);
					}}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown" || event.key === "ArrowUp") {
							event.preventDefault();
							selectIndex(selectedIndex + (event.key === "ArrowDown" ? 1 : -1));
						} else if (event.key === "Home" || event.key === "End") {
							event.preventDefault();
							selectIndex(event.key === "Home" ? 0 : REST_TIMER_OPTIONS.length - 1);
						}
					}}
					className="relative z-0 h-full snap-y snap-mandatory overflow-y-auto overscroll-contain py-[88px] text-center"
				>
					<div aria-hidden="true" className="h-0" />
					{REST_TIMER_OPTIONS.map((seconds, index) => (
						<div
							id={`rest-duration-${seconds}`}
							key={seconds}
							role="option"
							aria-selected={seconds === durationSeconds}
							onClick={() => selectIndex(index)}
							className={clsx(
								"flex h-11 shrink-0 snap-center cursor-pointer items-center justify-center text-base",
								seconds === durationSeconds ? "font-semibold text-mono-100" : "text-mono-400",
							)}
						>
							{seconds === 0 ? "Off" : formatRestDuration(seconds)}
						</div>
					))}
					<div aria-hidden="true" className="h-0" />
				</div>
			</div>
		</div>
	);
}

export default function SessionView({ id, onBack }: { id: string; onBack: () => void }) {
	const [setOptionsTarget, setSetOptionsTarget] = useState<SessionSet | null>(null);
	const [exerciseAction, setExerciseAction] = useState<{ position: number; exerciseId: string; mode: "menu" | "replace" } | null>(null);
	const [isAddingExercise, setIsAddingExercise] = useState(false);
	const [restTimerExerciseId, setRestTimerExerciseId] = useState<string | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const [restTimer, setRestTimer] = useState<RestTimerState>(REST_TIMER_OFF);
	const [restTimerReadyKey, setRestTimerReadyKey] = useState<string | null>(null);
	const [restTimerError, setRestTimerError] = useState<string | null>(null);
	const session = useLiveQuery(() => db.sessions.get(id), [id]);
	const sets = useLiveQuery(() => db.sessionSets.where("sessionId").equals(id).toArray(), [id], []);
	const exercises = useLiveQuery(() => db.exercises.toArray(), [], []);
	const restTimerStorageKey = `minifridge:rest-timer:${id}`;
	const previousSets = useLiveQuery(async () => {
		if (!session) return new Map<string, SessionSet>();

		const previousSession = (await db.sessions
			.where("startedAt")
			.below(session.startedAt)
			.reverse()
			.toArray())
			.find((candidate) => candidate.templateId === session.templateId);

		if (!previousSession) return new Map<string, SessionSet>();

		const priorSets = await db.sessionSets.where("sessionId").equals(previousSession.id).toArray();
		return new Map(priorSets.map((set) => [`${set.exerciseId}:${set.setNumber}`, set]));
	}, [id, session?.templateId, session?.startedAt], new Map<string, SessionSet>());
	const names = new Map(exercises.map((e) => [e.id, e.name]));
	const exerciseTypes = new Map(exercises.map((e) => [e.id, e.type ?? "strength"]));
	const unfinishedSets = sets.filter((set) => !set.done);
	const isActiveSession = Boolean(session && session.status !== "completed");
	const restTimerReady = restTimerReadyKey === restTimerStorageKey;
	const canFinishSession = sets.length > 0 && unfinishedSets.length === 0;
	const legacyTimerSet = restTimer.activeTimer?.exerciseId === null
		? sets
			.filter((set) => set.done && exerciseTypes.get(set.exerciseId) !== "cardio")
			.sort((a, b) => b.updatedAt - a.updatedAt)[0]
		: undefined;
	const activeRestExerciseId = restTimer.activeTimer
		? restTimer.activeTimer.exerciseId ?? legacyTimerSet?.exerciseId ?? null
		: null;

	const groups = new Map<number, SessionSet[]>();
	for (const s of [...sets].sort((a, b) => a.position - b.position || a.setNumber - b.setNumber)) {
		groups.set(s.position, [...(groups.get(s.position) ?? []), s]);
	}

	useEffect(() => {
		setRestTimerReadyKey(null);
		setRestTimerError(null);
		try {
			const stored = window.localStorage.getItem(restTimerStorageKey);
			if (stored === null) {
				setRestTimer(REST_TIMER_OFF);
			} else {
				const parsed: unknown = JSON.parse(stored);
				const restored = parseRestTimerState(parsed);
				if (!restored) throw new Error("Invalid saved rest timer");
				setRestTimer(restored);
			}
		} catch {
			setRestTimer(REST_TIMER_OFF);
			setRestTimerError("The saved rest timer could not be loaded and has been reset.");
		}
		setRestTimerReadyKey(restTimerStorageKey);
	}, [restTimerStorageKey]);

	useEffect(() => {
		if (restTimerReadyKey !== restTimerStorageKey) return;
		try {
			window.localStorage.setItem(restTimerStorageKey, JSON.stringify(restTimer));
		} catch {
			setRestTimerError("The rest timer could not be saved on this device.");
		}
	}, [restTimer, restTimerReadyKey, restTimerStorageKey]);

	useEffect(() => {
		if (!session || session.status === "completed") return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [session?.id, session?.status]);

	const elapsedSeconds = session
		? session.durationSeconds ?? Math.max(0, Math.floor(((session.finishedAt ?? now) - session.startedAt) / 1000))
		: 0;
	const durationHours = Math.floor(elapsedSeconds / 3600);
	const durationMinutes = Math.floor((elapsedSeconds % 3600) / 60);
	const durationRemainderSeconds = elapsedSeconds % 60;
	const durationLabel = `${durationHours}h${durationMinutes}m${durationRemainderSeconds}s`;
	const volume = sets.reduce((total, set) => total + (set.done ? set.weight * set.reps : 0), 0);
	const volumeLabel = `${Math.round(volume).toLocaleString()} lbs`;
	const restSecondsRemaining = restTimer.activeTimer === null
		? null
		: Math.max(0, Math.ceil((restTimer.activeTimer.endsAt - now) / 1000));

	function setExerciseRestDuration(exerciseId: string, durationSeconds: number) {
		setRestTimer((current) => {
			return {
				durationSecondsByExercise: {
					...current.durationSecondsByExercise,
					[exerciseId]: durationSeconds,
				},
				activeTimer: durationSeconds === 0 && current.activeTimer?.exerciseId === exerciseId
					? null
					: current.activeTimer,
			};
		});
	}

	function stopRestTimer() {
		setRestTimer((current) => ({ ...current, activeTimer: null }));
	}

	async function addSet(group: SessionSet[]) {
		const last = group[group.length - 1];
		if (!last || session?.status === "completed") return;
		await addSessionSet(id, last.exerciseId, last.position);
	}

	async function deleteSession() {
		if (!window.confirm("Delete this logged workout?")) return;
		await removeSession(id);
		onBack();
	}

	async function completeSession() {
		if (await finishSession(id)) onBack();
	}

	async function deleteSet(group: SessionSet[], set: SessionSet) {
		if (session?.status === "completed") return;
		await deleteSessionSet(id, set.position, set.id);
	}

	async function changeSetType(set: SessionSet, setType: NonNullable<SessionSet["setType"]>) {
		await patch("sessionSets", set.id, { setType });
	}

	async function updateSetCompletion(set: SessionSet, isCardio: boolean, done: boolean) {
		await patch("sessionSets", set.id, { done });
		if (!done || isCardio || !isActiveSession || restTimerReadyKey !== restTimerStorageKey) return;
		setRestTimer((current) => {
			const durationSeconds = getRestDuration(current, set.exerciseId);
			return durationSeconds > 0
				? { ...current, activeTimer: { exerciseId: set.exerciseId, endsAt: Date.now() + durationSeconds * 1000 } }
				: current;
		});
	}

	function closeExerciseActions() {
		setExerciseAction(null);
	}

	async function removeExercise(position: number) {
		if (!window.confirm("Remove this exercise and its sets from this workout?")) return false;
		await removeExerciseFromSession(id, position);
		closeExerciseActions();
		return true;
	}

	async function replaceExerciseWithSelection(exerciseIds: string[], updateRoutine: boolean) {
		if (!exerciseAction || !exerciseIds[0]) return;
		await replaceSessionExercise(
			id,
			exerciseAction.position,
			exerciseAction.exerciseId,
			exerciseIds[0],
			updateRoutine,
		);
	}

	async function addExercisesToSession(exerciseIds: string[], addToRoutine: boolean) {
		for (const exerciseId of exerciseIds) {
			await addExerciseToSession(id, exerciseId, addToRoutine);
		}
	}

	return (
		<section className="flex h-full min-h-0 flex-col gap-4">
			<div className="flex shrink-0 items-center justify-between gap-2">
				<button
					type="button"
					aria-label="Go back"
					title="Back"
					className={clsx(btn, "grid size-11 place-items-center p-0")}
					onClick={onBack}
				>
					<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-5">
						<path d="M19 12H5" />
						<path d="m12 19-7-7 7-7" />
					</svg>
				</button>
				<div className="min-w-0 flex-1 text-center">
					<h2 className="truncate text-lg font-semibold">{session?.name}</h2>
					{session && <p className="text-xs text-slate-400">{new Date(session.startedAt).toLocaleDateString()}</p>}
				</div>
				<div className="flex gap-2">
					{isActiveSession && (
						<button
							type="button"
							disabled={!canFinishSession}
							aria-describedby={!canFinishSession ? "finish-session-help" : undefined}
							className={clsx(acceptanceBtn, "text-base disabled:cursor-not-allowed disabled:opacity-40")}
							onClick={completeSession}
						>
							Finish
						</button>
					)}
					<button
						type="button"
						aria-label="Delete workout"
						title="Delete workout"
						className={clsx(refusalBtn, "grid size-11 place-items-center p-0 text-mono-100")}
						onClick={deleteSession}
					>
						<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="size-5">
							<path d="M3 6h18" />
							<path d="M8 6V4h8v2" />
							<path d="m19 6-1 14H6L5 6" />
							<path d="M10 11v5m4-5v5" />
						</svg>
					</button>
				</div>
			</div>
			{isActiveSession && !canFinishSession && (
				<p id="finish-session-help" role="status" className="shrink-0 text-center text-xs text-mono-400">
					{sets.length === 0
						? "Add an exercise before finishing this workout."
						: `There ${unfinishedSets.length === 1 ? "is" : "are"} ${unfinishedSets.length} unfinished ${unfinishedSets.length === 1 ? "set or activity" : "sets or activities"}. Complete or remove ${unfinishedSets.length === 1 ? "it" : "them"} before finishing.`}
				</p>
			)}
			
			<div className="shrink-0">
				<div className="mt-1 grid grid-cols-3 gap-1 text-center text-[10px] leading-tight text-mono-400">
					<span>Duration</span>
					<span>Volume</span>
					<span>Records</span>
				</div>
				<div className="mt-1 grid grid-cols-3 gap-1 text-center text-xs leading-tight text-blush-400">
					<span className="whitespace-nowrap tabular-nums">{durationLabel}</span>
					<span className="whitespace-nowrap tabular-nums">{volumeLabel}</span>
					<span className="whitespace-nowrap">—</span>
				</div>
			</div>

			{isActiveSession && restTimerError && <p role="alert" className="shrink-0 text-center text-xs text-blush-300">{restTimerError}</p>}

			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-mono-700">
				{groups.size === 0 && <p className="text-mono-400">No sets or activities yet. Add an exercise to start your workout.</p>}
				<div className="space-y-2">
				{[...groups.values()].map((group) => {
					const isCardio = exerciseTypes.get(group[0].exerciseId) === "cardio";
					const exerciseId = group[0].exerciseId;
					const exerciseName = names.get(exerciseId) ?? "Exercise";
					const restDuration = getRestDuration(restTimer, exerciseId);
					return (
					<div key={`group-${group[0].position}`}>
				<div className="p-3">
					<div className="flex items-center justify-between gap-2">
						<p className="min-w-0 flex-1 truncate font-medium">{names.get(group[0].exerciseId) ?? "Unknown exercise"}</p>
						<span className="shrink-0 rounded bg-mono-600 px-2 py-0.5 text-[10px] text-mono-300">
							{isCardio ? "Cardio" : "Strength"}
						</span>
						{session?.status !== "completed" && (
							<button
								type="button"
								aria-label={`Exercise actions for ${names.get(group[0].exerciseId) ?? "exercise"}`}
								title="Exercise actions"
								className="cursor-pointer grid size-9 shrink-0 place-items-center rounded-full text-mono-300 hover:bg-mono-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lavender-300"
								onClick={() => setExerciseAction({ position: group[0].position, exerciseId: group[0].exerciseId, mode: "menu" })}
							>
								<EllipsisVerticalIcon />
							</button>
						)}
					</div>
					{isActiveSession && !isCardio && (
						<div className="mt-2 flex items-center gap-2">
							<button
								type="button"
								aria-haspopup="dialog"
								aria-label={`Rest timer for ${exerciseName}`}
								disabled={!restTimerReady}
								className={clsx(baseBtn, "flex w-36 max-w-[42%] shrink-0 items-center justify-between gap-2 text-sm")}
								onClick={() => setRestTimerExerciseId(exerciseId)}
							>
								<span className="min-w-0 truncate">Rest timer</span>
								<span className="shrink-0 tabular-nums">
									{restDuration === 0 ? "Off" : formatRestDuration(restDuration)}
								</span>
							</button>
							{activeRestExerciseId === exerciseId && restSecondsRemaining !== null && (
								<div role="status" aria-live="polite" className="flex min-w-0 flex-1 items-center justify-end gap-2">
									<span className="whitespace-nowrap text-sm font-medium tabular-nums">
										{restSecondsRemaining === 0 ? "Rest complete" : formatRestCountdown(restSecondsRemaining)}
									</span>
									<button type="button" className={clsx(baseBtn, "shrink-0")} onClick={stopRestTimer}>
										{restSecondsRemaining === 0 ? "Dismiss" : "Skip"}
									</button>
								</div>
							)}
						</div>
					)}
					<div className={`mt-1 grid ${isCardio ? "grid-cols-[2rem_repeat(2,minmax(0,1fr))_2rem]" : "grid-cols-[2rem_repeat(3,minmax(0,1fr))_2rem]"} gap-2 px-0.5 text-[10px] leading-tight text-mono-400`}>
						<span className="text-center">{isCardio ? "Activity" : "Set"}</span>
						{isCardio ? (
							<>
								<span className="pl-3">Duration (min)</span>
								<span className="pl-3">Distance (mi)</span>
							</>
						) : (
							<>
								<span className="pl-3">Prev</span>
								<span className="pl-3">Weight</span>
								<span className="pl-3">Reps</span>
							</>
						)}
						<span aria-hidden="true" />
					</div>
					<ul className="mt-1 space-y-1">
						{group.map((s) => (
							<li key={s.id}>
								<SwipeToDelete
									label={`${isCardio ? "activity" : "set"} ${s.setNumber} of ${names.get(s.exerciseId) ?? "exercise"}`}
									onDelete={() => void deleteSet(group, s)}
								>
									<div className={`grid ${isCardio ? "grid-cols-[2rem_repeat(2,minmax(0,1fr))_2rem]" : "grid-cols-[2rem_repeat(3,minmax(0,1fr))_2rem]"} items-center gap-2 p-0.5`}>
										{isCardio ? (
											<span className="grid size-7 place-items-center rounded-md bg-mono-600 text-[10px] font-medium text-mono-100">
												A{s.setNumber}
											</span>
										) : (
										<button
											type="button"
											aria-label={`Set ${s.setNumber} type${s.setType ? `: ${s.setType}` : ""}`}
											onClick={() => setSetOptionsTarget(s)}
											className="cursor-pointer flex size-7 flex-col items-center justify-center rounded-md bg-mono-600 text-[10px] font-medium text-mono-100 hover:bg-mono-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lavender-300"
										>
											{s.setType && s.setType === "normal" && s.setNumber}
											{s.setType && s.setType !== "normal" && (
												<span className="text-[8px] leading-none text-lavender-200">
													{SET_TYPE_SHORT_LABELS[s.setType]}
												</span>
											)}
										</button>
										)}
										{isCardio ? (
											<>
												<Num
													label={`Activity ${s.setNumber} duration in minutes`}
													hideLabel
													value={s.durationMinutes ?? 0}
													onCommit={(durationMinutes) => patch("sessionSets", s.id, { durationMinutes })}
												/>
												<Num
													label={`Activity ${s.setNumber} distance in miles`}
													hideLabel
													step={0.1}
													decimalPlaces={1}
													value={s.distanceMiles ?? 0}
													onCommit={(distanceMiles) => patch("sessionSets", s.id, { distanceMiles })}
												/>
											</>
										) : (
											<>
												<span
													className="text-center text-xs text-mono-400"
													aria-label={previousSets.get(`${s.exerciseId}:${s.setNumber}`)
														? `Previous weight ${previousSets.get(`${s.exerciseId}:${s.setNumber}`)?.weight} pounds`
														: "No previous set"}
												>
													{previousSets.get(`${s.exerciseId}:${s.setNumber}`)?.weight ?? "—"}
												</span>
												<Num label={`Set ${s.setNumber} weight`} hideLabel value={s.weight} onCommit={(v) => patch("sessionSets", s.id, { weight: v })} />
												<Num label={`Set ${s.setNumber} reps`} hideLabel value={s.reps} onCommit={(v) => patch("sessionSets", s.id, { reps: Math.round(v) })} />
											</>
										)}
										<input
											type="checkbox" className="size-5 justify-self-center accent-lavender-500" aria-label={`${isCardio ? "Activity" : "Set"} ${s.setNumber} done`}
											checked={s.done} onChange={(e) => void updateSetCompletion(s, isCardio, e.target.checked)}
										/>
									</div>
								</SwipeToDelete>
							</li>
						))}
					</ul>
					<div className="mt-2 flex gap-2">
						<button
							type="button"
							disabled={session?.status === "completed"}
							className={clsx(acceptanceBtn, "w-full text-base disabled:cursor-not-allowed disabled:opacity-40")}
							onClick={() => addSet(group)}
						>
							{isCardio ? "Add activity" : "Add set"}
						</button>
					</div>
				</div>
					</div>
					);
				})}
        {
          session?.status !== "completed" &&
          <button
            type="button"
            className={clsx(acceptanceBtn, "w-full")}
            onClick={() => setIsAddingExercise(true)}
          >
            Add exercise
          </button>
        }
				</div>
			</div>
			{setOptionsTarget && (
				<SettingSetTypeSheet
					title={`Set ${setOptionsTarget.setNumber} type`}
					onClose={() => setSetOptionsTarget(null)}
					onSelect={(setType) => changeSetType(setOptionsTarget, setType)}
				/>
			)}
			{exerciseAction?.mode === "menu" && (
				<ExerciseActionsSheet
					exerciseName={names.get(exerciseAction.exerciseId) ?? "Exercise"}
					onClose={closeExerciseActions}
					onReplace={() => setExerciseAction({ ...exerciseAction, mode: "replace" })}
					onRemove={() => removeExercise(exerciseAction.position)}
				/>
			)}
			{exerciseAction?.mode === "replace" && (
				<AddExercisesSheet
					title="Replace exercise"
					submitLabel="Replace"
					singleSelect
					excludeIds={[exerciseAction.exerciseId]}
					routineOption={Boolean(session?.templateId)}
					routineOptionLabel="Also use this exercise in future workouts from this routine"
					onClose={closeExerciseActions}
					onSubmit={replaceExerciseWithSelection}
					data={exercises}
				/>
			)}
			{isAddingExercise && (
				<AddExercisesSheet
					onClose={() => setIsAddingExercise(false)}
					onSubmit={addExercisesToSession}
					data={exercises}
					routineOption={Boolean(session?.templateId)}
				/>
			)}
			{restTimerExerciseId && (
				<Sheet
					title={`${names.get(restTimerExerciseId) ?? "Exercise"} rest timer`}
					onClose={() => setRestTimerExerciseId(null)}
				>
					<div className="space-y-4">
						<p className="text-sm text-mono-300">Automatically start this timer when you complete a strength set.</p>
						<RestDurationPicker
							durationSeconds={getRestDuration(restTimer, restTimerExerciseId)}
							onChange={(durationSeconds) => setExerciseRestDuration(restTimerExerciseId, durationSeconds)}
						/>
						{restTimerError && <p role="alert" className="text-sm text-blush-300">{restTimerError}</p>}
					</div>
				</Sheet>
			)}
		</section>
	);
}
