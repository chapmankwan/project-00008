

"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { db, type Session, type SessionSet } from "@/lib/db";

function formatDuration(seconds = 0) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);

    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m`;
    return `${seconds}s`;
}

function getSessionVolume(
    session: Session,
    sets: SessionSet[],
    exerciseTypes: Map<string, "strength" | "cardio">,
) {
    if (session.totalVolume !== undefined) return session.totalVolume;

    return sets
        .filter((set) => set.sessionId === session.id && set.done)
        .reduce((total, set) =>
            total + (exerciseTypes.get(set.exerciseId) === "cardio" ? 0 : set.weight * set.reps),
        0);
}

type ExerciseSummary = {
    exerciseId: string;
    name: string;
    isCardio: boolean;
    recordDate?: number;
    sets: SessionSet[];
    bestWeight?: number;
    bestReps?: number;
    bestDistance?: number;
    longestDuration?: number;
};

function getExerciseSessions(summary: ExerciseSummary, sessionById: Map<string, Session>) {
    const groups = new Map<string, SessionSet[]>();
    for (const set of summary.sets) {
        const exerciseSets = groups.get(set.sessionId) ?? [];
        exerciseSets.push(set);
        groups.set(set.sessionId, exerciseSets);
    }

    return [...groups.entries()]
        .map(([sessionId, exerciseSets]) => ({
            session: sessionById.get(sessionId),
            exerciseSets,
        }))
        .filter((item): item is { session: Session; exerciseSets: SessionSet[] } => !!item.session)
        .sort((a, b) => (b.session.finishedAt ?? b.session.startedAt) - (a.session.finishedAt ?? a.session.startedAt));
}

function toLocalDateKey(timestamp: number) {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function getHeatmapLevel(count: number) {
    if (count === 0) return 0;
    if (count === 1) return 1;
    if (count <= 3) return 2;
    if (count <= 5) return 3;
    return 4;
}

const HEATMAP_COLORS = [
    "bg-mono-600",
    "bg-lavender-900",
    "bg-lavender-700",
    "bg-lavender-500",
    "bg-lavender-300",
];
const HEATMAP_LEVEL_LABELS = [
    "No workouts",
    "1 workout",
    "2 to 3 workouts",
    "4 to 5 workouts",
    "6 or more workouts",
];

export const ProfileView = () => {
    const sessions = useLiveQuery(
        () => db.sessions.orderBy("startedAt").reverse().toArray(),
        [],
        [],
    );
    const sets = useLiveQuery(() => db.sessionSets.toArray(), [], []);
    const exercises = useLiveQuery(() => db.exercises.toArray(), [], []);

    const completedSessions = sessions.filter((session) => session.status === "completed");
    const exerciseTypes = new Map(exercises.map((exercise) =>
        [exercise.id, exercise.type ?? "strength"] as const));
    const totalVolume = completedSessions.reduce(
        (total, session) => total + getSessionVolume(session, sets, exerciseTypes),
        0,
    );
    const totalDuration = completedSessions.reduce(
        (total, session) => total + (session.durationSeconds ?? 0),
        0,
    );
    const recentSessions = completedSessions.slice(0, 10);
    const completedSessionIds = new Set(completedSessions.map((session) => session.id));
    const completedSets = sets.filter((set) => set.done && completedSessionIds.has(set.sessionId));
    const sessionById = new Map(completedSessions.map((session) => [session.id, session]));
    const exerciseHistory = new Map<string, SessionSet[]>();

    for (const set of completedSets) {
        const history = exerciseHistory.get(set.exerciseId) ?? [];
        history.push(set);
        exerciseHistory.set(set.exerciseId, history);
    }

    const exerciseSummaries: ExerciseSummary[] = [...exerciseHistory.entries()]
        .map(([exerciseId, exerciseSets]) => {
            const exercise = exercises.find((item) => item.id === exerciseId);
            const isCardio = exercise?.type === "cardio";
            const sortedSets = exerciseSets
                .slice()
                .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

            if (isCardio) {
                const bestDistance = exerciseSets.reduce((best, set) =>
                    set.distanceMiles !== undefined ? Math.max(best, set.distanceMiles) : best,
                0);
                const longestDuration = exerciseSets.reduce((best, set) =>
                    set.durationMinutes !== undefined ? Math.max(best, set.durationMinutes) : best,
                0);
                const bestSet = exerciseSets
                    .filter((set) => (set.distanceMiles ?? 0) === bestDistance)
                    .sort((a, b) => (b.durationMinutes ?? 0) - (a.durationMinutes ?? 0))[0];
                const recordDate = bestSet ? sessionById.get(bestSet.sessionId)?.finishedAt
                    ?? sessionById.get(bestSet.sessionId)?.startedAt
                    : undefined;

                return {
                    exerciseId,
                    name: exercise?.name ?? "Unknown exercise",
                    isCardio,
                    bestDistance,
                    longestDuration,
                    recordDate,
                    sets: sortedSets,
                };
            }

            const bestWeight = exerciseSets.reduce((best, set) => Math.max(best, set.weight), 0);
            const bestSet = exerciseSets
                .filter((set) => set.weight === bestWeight)
                .sort((a, b) => b.reps - a.reps)[0];
            const recordDate = bestSet ? sessionById.get(bestSet.sessionId)?.finishedAt
                ?? sessionById.get(bestSet.sessionId)?.startedAt
                : undefined;

            return {
                exerciseId,
                name: exercise?.name ?? "Unknown exercise",
                isCardio,
                bestWeight,
                bestReps: bestSet?.reps ?? 0,
                recordDate,
                sets: sortedSets,
            };
        })
        .sort((a, b) => a.name.localeCompare(b.name));

    const personalRecords = exerciseSummaries
        .filter((summary) => summary.isCardio
            ? (summary.bestDistance ?? 0) > 0 || (summary.longestDuration ?? 0) > 0
            : (summary.bestWeight ?? 0) > 0)
        .slice(0, 6);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const currentWeekStart = new Date(today);
    currentWeekStart.setDate(today.getDate() - today.getDay());
    const firstWorkoutAt = completedSessions.reduce(
        (earliest, session) => Math.min(earliest, session.finishedAt ?? session.startedAt),
        Number.POSITIVE_INFINITY,
    );
    const firstWorkoutWeek = Number.isFinite(firstWorkoutAt) ? new Date(firstWorkoutAt) : null;
    firstWorkoutWeek?.setHours(0, 0, 0, 0);
    firstWorkoutWeek?.setDate(firstWorkoutWeek.getDate() - firstWorkoutWeek.getDay());

    let heatmapWeekCount = 0;
    if (firstWorkoutWeek) {
        const weekCursor = new Date(currentWeekStart);
        while (heatmapWeekCount < 12 && weekCursor >= firstWorkoutWeek) {
            heatmapWeekCount++;
            weekCursor.setDate(weekCursor.getDate() - 7);
        }
        heatmapWeekCount = Math.max(4, heatmapWeekCount);
    }

    const heatmapStart = new Date(currentWeekStart);
    heatmapStart.setDate(currentWeekStart.getDate() - Math.max(0, heatmapWeekCount - 1) * 7);

    const workoutCounts = new Map<string, number>();
    for (const session of completedSessions) {
        const key = toLocalDateKey(session.finishedAt ?? session.startedAt);
        workoutCounts.set(key, (workoutCounts.get(key) ?? 0) + 1);
    }

    const heatmapWeeks = Array.from({ length: heatmapWeekCount }, (_, weekIndex) =>
        Array.from({ length: 7 }, (_, dayIndex) => {
            const date = new Date(heatmapStart);
            date.setDate(heatmapStart.getDate() + (weekIndex * 7) + dayIndex);
            const count = date > today ? 0 : (workoutCounts.get(toLocalDateKey(date.getTime())) ?? 0);
            return { date, count };
        }),
    );

    const heatmapMonthLabels = heatmapWeeks.map((week) => {
        const monthStart = week.find((day) => day.date.getDate() === 1);
        return monthStart
            ? monthStart.date.toLocaleDateString(undefined, { month: "short" })
            : "";
    });
    const heatmapWidth = `${(heatmapWeekCount / 12) * 100}%`;

    return (
        <section className="space-y-5">
            <header>
                <h2 className="text-lg font-semibold">Profile</h2>
                <p className="mt-1 text-sm text-mono-300">Your completed workout totals</p>
            </header>

            <div className="grid grid-cols-3 gap-2">
                <div className="rounded-2xl border border-mono-500/30 bg-mono-700/70 p-3 text-center">
                    <p className="text-[10px] uppercase tracking-wide text-mono-400">Workouts</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums">{completedSessions.length}</p>
                </div>
                <div className="rounded-2xl border border-mono-500/30 bg-mono-700/70 p-3 text-center">
                    <p className="text-[10px] uppercase tracking-wide text-mono-400">Total volume</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums">{Math.round(totalVolume).toLocaleString()}</p>
                    <p className="text-[10px] text-mono-400">lbs</p>
                </div>
                <div className="rounded-2xl border border-mono-500/30 bg-mono-700/70 p-3 text-center">
                    <p className="text-[10px] uppercase tracking-wide text-mono-400">Training time</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums">{formatDuration(totalDuration)}</p>
                </div>
            </div>

            <section className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-mono-300">Workout activity</h3>
                    <div className="flex items-center gap-1 text-[10px] text-mono-400">
                        <span>Less</span>
                        {HEATMAP_COLORS.map((color, index) => (
                            <span key={color} aria-label={HEATMAP_LEVEL_LABELS[index]} title={HEATMAP_LEVEL_LABELS[index]} className={`size-2.5 rounded-sm ${color}`} />
                        ))}
                        <span>More</span>
                    </div>
                </div>

                {heatmapWeekCount === 0 ? (
                    <div className="rounded-2xl border border-mono-500/30 bg-mono-700/60 p-4 text-center">
                        <p className="text-sm text-mono-300">Complete a workout to start your activity calendar.</p>
                    </div>
                ) : (
                    <div className="rounded-2xl border border-mono-500/30 bg-mono-700/70 p-3">
                        <div className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2">
                            <span aria-hidden="true" />
                            <div
                                className="grid w-full max-w-64 gap-x-1 text-[10px] leading-3 text-mono-400"
                                style={{
                                    width: heatmapWidth,
                                    gridTemplateColumns: `repeat(${heatmapWeekCount}, minmax(0, 1fr))`,
                                }}
                            >
                                {heatmapMonthLabels.map((label, index) => (
                                    <span key={index} className="overflow-visible whitespace-nowrap">{label}</span>
                                ))}
                            </div>
                            <div className="grid grid-rows-7 gap-y-1 text-[9px] leading-none text-mono-400">
                                {["Sun", "", "Tue", "", "Thu", "", "Sat"].map((label, index) => (
                                    <span key={index} className="flex items-center">{label}</span>
                                ))}
                            </div>
                            <div
                                role="grid"
                                aria-label={`Workout activity over the last ${heatmapWeekCount} weeks`}
                                className="grid w-full max-w-64 grid-flow-col grid-rows-7 gap-1"
                                style={{
                                    width: heatmapWidth,
                                    gridTemplateColumns: `repeat(${heatmapWeekCount}, minmax(0, 1fr))`,
                                }}
                            >
                                {heatmapWeeks.flatMap((week, weekIndex) =>
                                    week.map(({ date, count }) => {
                                        const isFuture = date > today;
                                        const level = isFuture ? 0 : getHeatmapLevel(count);
                                        const dateLabel = date.toLocaleDateString(undefined, {
                                            month: "short",
                                            day: "numeric",
                                            year: "numeric",
                                        });
                                        return (
                                            <span
                                                key={`${weekIndex}-${date.toISOString()}`}
                                                role="gridcell"
                                                title={`${dateLabel}: ${count} ${count === 1 ? "workout" : "workouts"}`}
                                                aria-label={`${dateLabel}: ${count} ${count === 1 ? "workout" : "workouts"}`}
                                                className={`aspect-square w-full max-w-3.5 justify-self-center rounded-[3px] ${isFuture ? "bg-mono-800/40" : HEATMAP_COLORS[level]}`}
                                            />
                                        );
                                    }),
                                )}
                            </div>
                        </div>
                    </div>
                )}
            </section>

            <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-mono-300">Personal records</h3>

                {personalRecords.length === 0 ? (
                    <div className="rounded-2xl border border-mono-500/30 bg-mono-700/60 p-4 text-center">
                        <p className="text-sm text-mono-300">Complete a strength or cardio exercise to set a record.</p>
                    </div>
                ) : (
                    <ul className="grid grid-cols-2 gap-2">
                        {personalRecords.map((summary) => (
                            <li key={summary.exerciseId} className="rounded-2xl border border-mono-500/30 bg-mono-700/70 p-3">
                                <p className="truncate text-sm font-medium">{summary.name}</p>
                                {summary.isCardio ? (
                                    <p className="mt-1 text-lg font-semibold text-lavender-300 tabular-nums">
                                        {summary.bestDistance ?? 0} mi
                                    </p>
                                ) : (
                                    <p className="mt-1 text-lg font-semibold text-lavender-300 tabular-nums">
                                        {summary.bestWeight ?? 0} lbs × {summary.bestReps ?? 0}
                                    </p>
                                )}
                                <p className="mt-1 text-[10px] text-mono-400">
                                    {summary.recordDate
                                        ? new Date(summary.recordDate).toLocaleDateString(undefined, {
                                            month: "short",
                                            day: "numeric",
                                            year: "numeric",
                                        })
                                        : "No date"}
                                </p>
                                {summary.isCardio && (
                                    <p className="mt-0.5 text-xs text-mono-300">
                                        {summary.longestDuration ?? 0} min longest
                                    </p>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-mono-300">Exercise history</h3>

                {exerciseSummaries.length === 0 ? (
                    <div className="rounded-2xl border border-mono-500/30 bg-mono-700/60 p-4 text-center">
                        <p className="text-sm text-mono-300">Your exercise history will appear after a workout is finished.</p>
                    </div>
                ) : (
                    <ul className="space-y-2">
                        {exerciseSummaries.map((summary) => {
                            const exerciseSessions = getExerciseSessions(summary, sessionById);
                            return (
                                <li key={summary.exerciseId}>
                                    <details className="rounded-2xl border border-mono-500/30 bg-mono-700/70 open:bg-mono-700/90">
                                        <summary className="cursor-pointer list-none px-4 py-3">
                                            <div className="flex items-center justify-between gap-3">
                                                <div className="min-w-0">
                                                    <p className="truncate font-medium">{summary.name}</p>
                                                    <p className="mt-0.5 text-xs text-mono-400">
                                                        {exerciseSessions.length} {exerciseSessions.length === 1 ? "workout" : "workouts"}
                                                    </p>
                                                </div>
                                                {summary.isCardio ? (
                                                    <span className="shrink-0 text-right text-sm text-lavender-300 tabular-nums">
                                                        {summary.bestDistance ?? 0} mi best
                                                    </span>
                                                ) : (
                                                    <span className="shrink-0 text-right text-sm text-lavender-300 tabular-nums">
                                                        {summary.bestWeight ?? 0} lbs best
                                                    </span>
                                                )}
                                            </div>
                                        </summary>
                                        <div className="border-t border-mono-500/20 px-4 py-2">
                                            {exerciseSessions.slice(0, 10).map(({ session, exerciseSets }) => {
                                                if (summary.isCardio) {
                                                    const bestDistance = exerciseSets.reduce((best, set) =>
                                                        Math.max(best, set.distanceMiles ?? 0), 0);
                                                    const longestDuration = exerciseSets.reduce((best, set) =>
                                                        Math.max(best, set.durationMinutes ?? 0), 0);
                                                    return (
                                                        <div key={session.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                                                            <div className="min-w-0">
                                                                <p className="truncate">{session.name}</p>
                                                                <p className="text-xs text-mono-400">
                                                                    {new Date(session.finishedAt ?? session.startedAt).toLocaleDateString()}
                                                                </p>
                                                            </div>
                                                            <span className="shrink-0 text-right text-mono-200 tabular-nums">
                                                                {bestDistance} mi · {longestDuration} min
                                                            </span>
                                                        </div>
                                                    );
                                                }

                                                const bestWeight = exerciseSets.reduce((best, set) =>
                                                    Math.max(best, set.weight), 0);
                                                const bestReps = exerciseSets
                                                    .filter((set) => set.weight === bestWeight)
                                                    .reduce((best, set) => Math.max(best, set.reps), 0);
                                                const volume = exerciseSets.reduce((total, set) =>
                                                    total + set.weight * set.reps, 0);
                                                return (
                                                    <div key={session.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                                                        <div className="min-w-0">
                                                            <p className="truncate">{session.name}</p>
                                                            <p className="text-xs text-mono-400">
                                                                {new Date(session.finishedAt ?? session.startedAt).toLocaleDateString()}
                                                            </p>
                                                        </div>
                                                        <span className="shrink-0 text-right tabular-nums">
                                                            <span className="block text-mono-200">{bestWeight} lbs × {bestReps}</span>
                                                            <span className="block text-xs text-mono-400">{volume.toLocaleString()} lbs volume</span>
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </details>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </section>

            <section className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-mono-300">Recent workouts</h3>

                {recentSessions.length === 0 ? (
                    <div className="rounded-2xl border border-mono-500/30 bg-mono-700/60 p-5 text-center">
                        <p className="font-medium">No completed workouts yet</p>
                        <p className="mt-1 text-sm text-mono-300">Finished workouts will appear here.</p>
                    </div>
                ) : (
                    <div className="overflow-hidden rounded-2xl border border-mono-500/30">
                        <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_5.5rem] gap-2 border-b border-mono-500/30 bg-mono-700/80 px-3 py-2 text-[10px] uppercase tracking-wide text-mono-400">
                            <span>Workout</span>
                            <span className="text-right">Time</span>
                            <span className="text-right">Volume</span>
                        </div>
                        <ul>
                            {recentSessions.map((session) => (
                                <li
                                    key={session.id}
                                    className="grid grid-cols-[minmax(0,1fr)_4.5rem_5.5rem] gap-2 px-3 py-3 text-sm border-b border-mono-500/20 last:border-b-0"
                                >
                                    <div className="min-w-0">
                                        <p className="truncate font-medium">{session.name}</p>
                                        <p className="mt-0.5 text-xs text-mono-400">
                                            {new Date(session.finishedAt ?? session.startedAt).toLocaleDateString(undefined, {
                                                month: "short",
                                                day: "numeric",
                                                year: "numeric",
                                            })}
                                        </p>
                                    </div>
                                    <span className="self-center text-right text-mono-200 tabular-nums">
                                        {formatDuration(session.durationSeconds)}
                                    </span>
                                    <span className="self-center text-right text-mono-200 tabular-nums">
                                        {Math.round(getSessionVolume(session, sets, exerciseTypes)).toLocaleString()} lbs
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </section>
        </section>
    );
};