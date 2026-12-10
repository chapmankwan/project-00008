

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