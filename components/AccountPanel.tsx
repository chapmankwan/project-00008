"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type SyncConflict, type SyncConflictVersion } from "@/lib/db";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { getSyncError, resolveSyncConflict, subscribeToSyncErrors } from "@/lib/sync";
import { acceptanceBtn, baseBtn, simpleInput } from "@/components/ui";

function getErrorMessage(error: unknown, fallback: string) {
    return error instanceof Error ? error.message : fallback;
}

function tableLabel(table: SyncConflict["table"]) {
    switch (table) {
        case "exercises": return "Exercise";
        case "templates": return "Routine";
        case "templateExercises": return "Routine exercise";
        case "sessions": return "Workout";
        case "sessionSets": return "Workout set";
    }
}

function versionLabel(table: SyncConflict["table"], version: SyncConflictVersion) {
    if (version.deleted) return "Deleted";
    const payload = version.payload;
    if (!payload) return "Unavailable";

    if (table === "sessionSets") {
        const setNumber = typeof payload.setNumber === "number" ? `Set ${payload.setNumber}` : "Workout set";
        const reps = typeof payload.reps === "number" ? `${payload.reps} reps` : null;
        const weight = typeof payload.weight === "number" ? `${payload.weight} weight` : null;
        const duration = typeof payload.durationMinutes === "number" ? `${payload.durationMinutes} min` : null;
        return [setNumber, reps, weight, duration].filter(Boolean).join(" · ");
    }

    for (const field of ["name", "exerciseId", "id"]) {
        if (typeof payload[field] === "string") return payload[field];
    }
    return "Changed";
}

export function AccountPanel() {
    const [client, setClient] = useState<SupabaseClient | null>(null);
    const [email, setEmail] = useState("");
    const [userEmail, setUserEmail] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);
    const [syncError, setSyncError] = useState(getSyncError);
    const conflicts = useLiveQuery(
        () => db.syncConflicts.toArray().then((items) => items.sort((a, b) => a.detectedAt - b.detectedAt)),
        [],
        [],
    );
    const [resolvingConflict, setResolvingConflict] = useState<string | null>(null);

    useEffect(() => {
        return subscribeToSyncErrors(() => setSyncError(getSyncError()));
    }, []);

    useEffect(() => {
        let isMounted = true;
        let supabaseClient: SupabaseClient | null;

        try {
            supabaseClient = getSupabaseBrowserClient();
        } catch (error) {
            setErrorMessage(getErrorMessage(error, "Supabase could not be initialized."));
            setIsLoading(false);
            return;
        }

        if (!supabaseClient) {
            setIsLoading(false);
            return;
        }

        setClient(supabaseClient);
        const { data: { subscription } } = supabaseClient.auth.onAuthStateChange((_event, session) => {
            setUserEmail(session?.user.email ?? null);
            setIsLoading(false);
            setErrorMessage(null);
        });

        void supabaseClient.auth.getSession().then(({ data, error }) => {
            if (!isMounted) return;
            if (error) setErrorMessage(error.message);
            setUserEmail(data.session?.user.email ?? null);
            setIsLoading(false);
        }).catch((error: unknown) => {
            if (!isMounted) return;
            setErrorMessage(getErrorMessage(error, "Could not check the account session."));
            setIsLoading(false);
        });

        return () => {
            isMounted = false;
            subscription.unsubscribe();
        };
    }, []);

    async function sendSignInLink(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!client) {
            setErrorMessage("Supabase authentication is not configured.");
            return;
        }

        setIsSubmitting(true);
        setErrorMessage(null);
        setStatusMessage(null);
        try {
            const { error } = await client.auth.signInWithOtp({
                email: email.trim(),
                options: { emailRedirectTo: window.location.origin },
            });
            if (error) {
                setErrorMessage(error.message);
                return;
            }
            setStatusMessage("Check your email for a sign-in link. First-time sign-in creates your account.");
        } catch (error) {
            setErrorMessage(getErrorMessage(error, "Could not send the sign-in link."));
        } finally {
            setIsSubmitting(false);
        }
    }

    async function signOut() {
        if (!client) {
            setErrorMessage("Supabase authentication is not configured.");
            return;
        }

        setIsSubmitting(true);
        setErrorMessage(null);
        setStatusMessage(null);
        try {
            const { error } = await client.auth.signOut();
            if (error) {
                setErrorMessage(error.message);
                return;
            }
            setStatusMessage("You have been signed out.");
        } catch (error) {
            setErrorMessage(getErrorMessage(error, "Could not sign out."));
        } finally {
            setIsSubmitting(false);
        }
    }

    async function resolveConflict(conflict: SyncConflict, choice: "local" | "server") {
        setResolvingConflict(conflict.key);
        setErrorMessage(null);
        try {
            await resolveSyncConflict(conflict.table, conflict.recordId, choice);
        } catch (error) {
            setErrorMessage(getErrorMessage(error, "Could not resolve this sync conflict."));
        } finally {
            setResolvingConflict(null);
        }
    }

    return (
        <section className="space-y-3 rounded-2xl border border-mono-500/30 bg-mono-700/70 p-4">
            <div>
                <h2 className="font-semibold">Account</h2>
                <p className="mt-1 text-xs text-mono-300">
                    Signed-in workouts sync across devices when online. The app remains usable offline.
                </p>
            </div>

            {isLoading ? (
                <p role="status" className="text-sm text-mono-300">Checking account…</p>
            ) : errorMessage && !client ? (
                <p role="alert" className="text-sm text-blush-300">{errorMessage}</p>
            ) : !client ? (
                <p role="status" className="text-sm text-mono-300">
                    Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY to your local environment to enable sign-in.
                </p>
            ) : userEmail ? (
                <div className="flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-sm text-mono-100">{userEmail}</p>
                    <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => void signOut()}
                        className={`${baseBtn} min-h-10 shrink-0 disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                        Sign out
                    </button>
                </div>
            ) : (
                <form onSubmit={sendSignInLink} className="space-y-2">
                    <label className="block space-y-1 text-xs text-mono-300">
                        <span>Email</span>
                        <input
                            type="email"
                            autoComplete="email"
                            required
                            value={email}
                            onChange={(event) => setEmail(event.target.value)}
                            className={simpleInput}
                            placeholder="you@example.com"
                        />
                    </label>
                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className={`${acceptanceBtn} min-h-10 w-full disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                        {isSubmitting ? "Sending link…" : "Email me a sign-in link"}
                    </button>
                    <p className="text-xs text-mono-400">
                        We’ll email a one-time link. Your account is created the first time you sign in.
                    </p>
                </form>
            )}

            {statusMessage && (
                <p role="status" className="text-sm text-lavender-200">{statusMessage}</p>
            )}
            {errorMessage && client && (
                <p role="alert" className="text-sm text-blush-300">{errorMessage}</p>
            )}
            {syncError && (
                <p role="alert" className="text-sm text-blush-300">Sync paused: {syncError}</p>
            )}
            {conflicts && conflicts.length > 0 && (
                <div className="space-y-3 border-t border-mono-500/30 pt-3" aria-live="polite">
                    <div>
                        <h3 className="text-sm font-semibold">Resolve conflicting changes</h3>
                        <p className="mt-1 text-xs text-mono-300">
                            Both versions are kept until you choose which one to keep.
                        </p>
                    </div>
                    <ul className="space-y-3">
                        {conflicts.map((conflict) => (
                            <li key={conflict.key} className="space-y-2 rounded-xl border border-mono-500/30 p-3">
                                <p className="text-sm font-medium">{tableLabel(conflict.table)}</p>
                                <div className="grid gap-2 text-xs text-mono-300 sm:grid-cols-2">
                                    <p><span className="text-mono-100">This device:</span> {versionLabel(conflict.table, conflict.local)}</p>
                                    <p><span className="text-mono-100">Synced version:</span> {versionLabel(conflict.table, conflict.server)}</p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        disabled={resolvingConflict !== null}
                                        onClick={() => void resolveConflict(conflict, "local")}
                                        className={`${acceptanceBtn} min-h-9 disabled:cursor-not-allowed disabled:opacity-50`}
                                    >
                                        Keep this device
                                    </button>
                                    <button
                                        type="button"
                                        disabled={resolvingConflict !== null}
                                        onClick={() => void resolveConflict(conflict, "server")}
                                        className={`${baseBtn} min-h-9 disabled:cursor-not-allowed disabled:opacity-50`}
                                    >
                                        Use synced version
                                    </button>
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </section>
    );
}
